"""APScheduler — reads all timing config from settings DB table. No hardcoded schedules.

The scheduler runs only in the worker process (`python -m backend.worker`, production layer step 3), never in the API:
its job list lives in memory, so every process that started one would run every job."""
import asyncio
import logging
from datetime import datetime, timezone, timedelta
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.interval import IntervalTrigger
from apscheduler.triggers.cron import CronTrigger

from backend import worker_liveness
from backend.models.db import SessionLocal, Setting

logger = logging.getLogger("jobnavigator.scheduler")

scheduler = AsyncIOScheduler()


def get_setting(db, key, default=None):
    """Read a setting value from DB."""
    row = db.query(Setting).filter(Setting.key == key).first()
    if row:
        return row.value
    return default


def _int_setting(db, key: str, default: str = "0") -> int:
    """A minutes-interval setting, or 0 (= disabled) if the stored value is junk; a bad value
    must not raise, since configure_scheduler() runs inside the app's lifespan and would take
    the whole backend down with it."""
    raw = get_setting(db, key, default)
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        logger.error(f"Setting '{key}' is not a whole number: {raw!r} — job disabled until it is fixed")
        return 0
    if value < 0:
        logger.error(f"Setting '{key}' is negative: {raw!r} — job disabled until it is fixed")
        return 0
    return value


# The settings that decide the schedule. The scheduler runs in its own process (backend/worker.py, production layer
# step 3), so a change saved through PATCH /api/settings reaches it by the worker re-reading these every minute
# (`reload_schedule_if_changed`), not by the API calling into it (decided 2026-11-14).
SCHEDULE_SETTING_KEYS = (
    "scrape_interval_minutes", "email_check_interval_minutes", "candidate_gmail_sync_interval_minutes",
    "backup_cron", "digest_cron", "h1b_cron", "cleanup_cron", "reject_cron",
)
SCHEDULE_RELOAD_JOB_ID = "schedule_settings_reload"
# The worker's liveness tick (backend/worker_liveness.py; production layer step 5).
WORKER_ALIVE_JOB_ID = "worker_alive"
# pg_dump's limit. The watchdog's (worker_liveness.WATCHDOG_SECONDS) must stay above it (test_worker_liveness.py).
BACKUP_TIMEOUT_SECONDS = 300

# The schedule settings as the running scheduler last applied them; None until configure_scheduler() first runs.
_applied_schedule: dict | None = None


def _read_schedule_settings() -> dict:
    """The stored values of SCHEDULE_SETTING_KEYS, as text (a missing row reads as None)."""
    db = SessionLocal()
    try:
        rows = db.query(Setting.key, Setting.value).filter(Setting.key.in_(SCHEDULE_SETTING_KEYS)).all()
    finally:
        db.close()
    stored = dict(rows)
    return {key: stored.get(key) for key in SCHEDULE_SETTING_KEYS}


def reload_schedule_if_changed() -> bool:
    """Reconfigure the scheduler when a schedule setting changed since it was last applied; True when it did."""
    if _read_schedule_settings() == _applied_schedule:
        return False
    logger.info("Schedule settings changed; reconfiguring the scheduler")
    configure_scheduler()
    return True


def configure_scheduler():
    """Read all intervals/crons from settings and (re)configure scheduler jobs; called at the worker's start and by
    `reload_schedule_if_changed` after a setting changes. Each value is read defensively so one bad row only skips
    its own job, never the rest of the schedule."""
    global _applied_schedule
    applied = _read_schedule_settings()
    db = SessionLocal()
    try:
        scrape_interval = _int_setting(db, "scrape_interval_minutes")
        email_interval = _int_setting(db, "email_check_interval_minutes")
        candidate_inbox_interval = _int_setting(db, "candidate_gmail_sync_interval_minutes", "5")
        backup_cron = str(get_setting(db, "backup_cron", "") or "").strip()
        digest_cron = str(get_setting(db, "digest_cron", "") or "").strip()
        h1b_cron = str(get_setting(db, "h1b_cron", "") or "").strip()
        cleanup_cron = str(get_setting(db, "cleanup_cron", "") or "").strip()
        reject_cron = str(get_setting(db, "reject_cron", "") or "").strip()
    finally:
        db.close()

    def _add_cron_job(func, job_id, cron_expr):
        """Parse a 5-field cron expression and add to scheduler. Empty = skip."""
        if not cron_expr:
            return
        try:
            parts = cron_expr.split()
            if len(parts) == 5:
                scheduler.add_job(
                    func,
                    CronTrigger(minute=parts[0], hour=parts[1], day=parts[2], month=parts[3], day_of_week=parts[4]),
                    id=job_id,
                    replace_existing=True,
                )
            else:
                logger.error(f"Invalid cron for {job_id}: '{cron_expr}' (need 5 fields) — job disabled until it is fixed")
        except Exception as e:
            logger.error(f"Invalid cron for {job_id}: '{cron_expr}': {e} — job disabled until it is fixed")

    scheduler.remove_all_jobs()

    # The worker's liveness tick, first and always: it is re-added on every reconfigure, so a reload never drops it.
    # On the event loop on purpose (async): a fresh file proves the loop turns. A late tick still runs (5 min grace).
    scheduler.add_job(worker_alive, IntervalTrigger(seconds=worker_liveness.TICK_SECONDS), id=WORKER_ALIVE_JOB_ID,
                      replace_existing=True, max_instances=1, coalesce=True, misfire_grace_time=300)

    # Interval-based jobs (0 = disabled). The old pool's scheduled scrape (`run_all_scrapes`) is no longer scheduled
    # (job search PR 2, decided 2026-11-10): jobs come from a candidate's search (`job_postings`), and its scoring
    # would name old jobs in logs that now point at `job_postings`. `scrape_interval_minutes` is ignored until the
    # clean-up PR removes the old pool.
    if scrape_interval > 0:
        logger.info("scrape_interval_minutes is set but the old pool's scheduled scrape is retired; not scheduled")

    if email_interval > 0:
        scheduler.add_job(
            run_email_check,
            IntervalTrigger(minutes=email_interval),
            id="email_check",
            replace_existing=True,
        )

    from backend.inbox.classification_worker import process_pending
    from backend.inbox.retention import purge_due
    scheduler.add_job(process_pending, IntervalTrigger(minutes=1), id="candidate_email_classification",
                      replace_existing=True, max_instances=1, coalesce=True)
    scheduler.add_job(purge_due, IntervalTrigger(hours=1), id="candidate_email_other_retention",
                      replace_existing=True, max_instances=1, coalesce=True)
    if candidate_inbox_interval > 0:
        scheduler.add_job(run_candidate_inbox_sync, IntervalTrigger(minutes=candidate_inbox_interval),
                          id="candidate_inbox_sync", replace_existing=True, max_instances=1, coalesce=True)

    # Grant cleanup must continue even when mailbox polling is disabled.
    scheduler.add_job(_cleanup_candidate_grants, IntervalTrigger(minutes=5),
                      id="candidate_google_grant_cleanup", replace_existing=True, max_instances=1, coalesce=True)

    # Picks up a schedule setting saved through the API (the API process has no scheduler to tell).
    scheduler.add_job(reload_schedule_if_changed, IntervalTrigger(minutes=1), id=SCHEDULE_RELOAD_JOB_ID,
                      replace_existing=True, max_instances=1, coalesce=True)

    # Cron-based jobs (empty = disabled)
    _add_cron_job(run_db_backup, "db_backup", backup_cron)
    _add_cron_job(send_daily_digest, "daily_digest", digest_cron)
    _add_cron_job(refresh_h1b_data, "h1b_refresh", h1b_cron)
    _add_cron_job(run_job_cleanup_auto, "job_cleanup", cleanup_cron)
    _add_cron_job(run_auto_reject, "auto_reject", reject_cron)

    _applied_schedule = applied
    logger.info(
        f"Scheduler configured: scrape every {scrape_interval}m, "
        f"email every {email_interval}m, {len(scheduler.get_jobs())} total jobs"
    )


# ── Run summaries ───────────────────────────────────────────────────────────
# JobRun.result_summary is what Stats > Run history shows next to a run. These read back rows
# the run itself just wrote, so a summary can never disagree with the log.


def _scrape_summary(since) -> str:
    from backend.models.db import ScrapeLog, Search, Company
    db = SessionLocal()
    try:
        from backend.scraper.orchestrator import empty_sources, source_errors
        rows = db.query(ScrapeLog).filter(ScrapeLog.ran_at >= since).all()
        if not rows:
            return "No sources ran"
        # A paused search / inactive company is not a problem to report — it was switched off
        # deliberately. Its row still counts toward "N sources ran" but not toward attention counts.
        off_searches = {s.id for s in db.query(Search).filter(Search.active == False).all()}
        off_companies = {c.id for c in db.query(Company).filter(Company.active == False).all()}

        def _live(r):
            return not (
                (r.search_id is not None and r.search_id in off_searches)
                or (r.company_id is not None and r.company_id in off_companies)
            )

        live = [r for r in rows if _live(r)]
        found = sum(r.new_jobs or 0 for r in rows)
        failed = sum(1 for r in live if r.error)
        # is_warning has three causes and they are not the same thing. A refused
        # board, a board that returned nothing while the others worked, and a run
        # that found nothing each get their own count — a run with 40 jobs from
        # LinkedIn and 0 from Indeed is not "empty".
        bad_source = {r.id for r in live if not r.error and source_errors(r.source_breakdown)}
        quiet_source = {r.id for r in live if not r.error and r.id not in bad_source
                        and empty_sources(r.source_breakdown)}
        warned = sum(1 for r in live if r.is_warning and not r.error
                     and r.id not in bad_source and r.id not in quiet_source)
        parts = [f"{len(rows)} source{'' if len(rows) == 1 else 's'}", f"+{found} new"]
        if failed:
            parts.append(f"{failed} failed")
        if bad_source:
            parts.append(f"{len(bad_source)} with a failed board")
        if quiet_source:
            parts.append(f"{len(quiet_source)} with a board that returned nothing")
        if warned:
            parts.append(f"{warned} empty")
        return " - ".join(parts)
    finally:
        db.close()


def _count_summary(count: int, noun: str, plural: str = None) -> str:
    """What a run did, e.g. "1 reply" / "3 replies", or "" for nothing; pass an explicit `plural` whenever it isn't just
    the noun plus an s."""
    if not count:
        return ""
    return f"{count} {noun}" if count == 1 else f"{count} {plural or noun + 's'}"


# ── Scheduled jobs ──────────────────────────────────────────────────────────
# A job runs on the worker's one event loop: blocking work in it (a subprocess, a long ORM loop) goes on a thread
# (`asyncio.to_thread`), or the loop stops ticking and the watchdog restarts the worker (backend/worker_liveness.py).
async def worker_alive():
    """The loop turned (production layer step 5): refresh the liveness file and tell the watchdog."""
    worker_liveness.tick()


async def run_all_scrapes():
    from backend.job_monitor import tracked_run, JobAlreadyRunningError
    try:
        async with tracked_run("scrape_all", "scheduler") as run:
            logger.info("Running all scrapes...")
            started = datetime.now(timezone.utc)
            from backend.scraper.orchestrator import run_all
            await run_all()
            # CV scoring happens per-search/company based on their auto_scoring_depth setting
            # Also score any saved-but-unscored jobs (from manual saves)
            from backend.analyzer.cv_scorer import analyze_unscored_jobs
            await analyze_unscored_jobs(status="saved")
            await check_scrape_health(since=started)
            run.summary = _scrape_summary(started)
    except JobAlreadyRunningError as e:
        logger.warning(f"Scheduler skipped: {e}")


async def run_email_check():
    from backend.job_monitor import tracked_run, JobAlreadyRunningError
    try:
        async with tracked_run("email_check", "scheduler") as run:
            logger.info("Running email check...")
            from backend.email_monitor.gmail_client import check_emails
            replies = await check_emails()
            run.summary = _count_summary(replies, "reply", "replies") or "No new replies"
    except JobAlreadyRunningError as e:
        logger.warning(f"Scheduler skipped: {e}")


def _cleanup_candidate_grants():
    from backend.api.routes_inbox import cleanup_expired_grants
    from backend.inbox.import_progress import recover_imports
    recover_imports()
    return cleanup_expired_grants()


def _sync_connected_candidate_mailboxes():
    from backend.inbox.sync_jobs import run_import
    from backend.models.candidates import CandidateMailbox
    from backend.models.tenancy import Firm
    with SessionLocal() as db:
        work = db.query(CandidateMailbox.firm_id, CandidateMailbox.candidate_id, CandidateMailbox.connected_at).join(
            Firm, Firm.id == CandidateMailbox.firm_id).filter(CandidateMailbox.status == 'CONNECTED',
            CandidateMailbox.refresh_token_ciphertext.isnot(None), Firm.status != 'SUSPENDED').all()
    return sum(run_import(firm, candidate, generation) >= 0 for firm, candidate, generation in work)


async def run_candidate_inbox_sync():
    """Periodic read-only import; classification belongs to the next PR."""
    from backend.job_monitor import tracked_run, JobAlreadyRunningError
    try:
        async with tracked_run("candidate_inbox_sync", "scheduler") as run:
            completed = await asyncio.to_thread(_sync_connected_candidate_mailboxes)
            run.summary = f"Synced {completed} candidate inboxes."
    except JobAlreadyRunningError as exc:
        logger.info("Candidate inbox sync skipped: %s", exc)


async def send_daily_digest():
    from backend.job_monitor import tracked_run, JobAlreadyRunningError
    try:
        async with tracked_run("daily_digest", "scheduler") as run:
            logger.info("Sending daily digest...")
            from backend.notifier.telegram import send_digest
            alerts = await send_digest()
            # Nothing sent (Telegram off, no chat, or the message refused) says so, as the manual digest does, so the run
            # writes no Scheduler row (issue #157).
            run.summary = _count_summary(alerts, "alert") or "No digest sent"
    except JobAlreadyRunningError as e:
        logger.warning(f"Scheduler skipped: {e}")


async def refresh_h1b_data():
    from backend.job_monitor import tracked_run, JobAlreadyRunningError
    try:
        async with tracked_run("h1b_refresh", "scheduler") as run:
            logger.info("Refreshing H-1B data...")
            from backend.models.db import VisaCache
            from backend.analyzer.h1b_checker import refresh_all_h1b
            started = datetime.now(timezone.utc)
            await refresh_all_h1b()
            _db = SessionLocal()
            try:
                # H-1B metrics live in VisaCache (keyed by company name), not on Company.
                refreshed = _db.query(VisaCache).filter(VisaCache.fetched_at >= started).count()
                with_data = _db.query(VisaCache).filter(VisaCache.has_data.is_(True)).count()
                run.summary = f"{refreshed} refreshed - {with_data} compan{'y' if with_data == 1 else 'ies'} with LCA data"
            finally:
                _db.close()
    except JobAlreadyRunningError as e:
        logger.warning(f"Scheduler skipped: {e}")


def _auto_reject_stale() -> str | None:
    """The auto-reject's database work, blocking (run on a thread): its run summary, or None when it is switched off."""
    db = SessionLocal()
    try:
        setting = db.query(Setting).filter(Setting.key == "auto_reject_after_days").first()
        days = int(setting.value) if setting and setting.value else 0
        if days <= 0:
            return None

        from backend.models.db import Application, record_transition
        cutoff = datetime.now(timezone.utc) - timedelta(days=days)
        keep_statuses = ["rejected", "offer"]
        stale = db.query(Application).filter(
            Application.candidate_id.is_(None),
            ~Application.status.in_(keep_statuses),
            Application.applied_at < cutoff,
        ).all()

        count = 0
        for app in stale:
            record_transition(app, "rejected", "scheduler")
            count += 1

        if count:
            db.commit()
            logger.info(f"Auto-rejected {count} applications (>{days} days)")
        return f"{count} application{'' if count == 1 else 's'} auto-rejected (>{days}d silent)"
    finally:
        db.close()


async def run_auto_reject():
    """Move old non-rejected/non-offer applications to rejected after X days."""
    from backend.job_monitor import tracked_run, JobAlreadyRunningError
    try:
        async with tracked_run("auto_reject", "scheduler") as run:
            summary = await asyncio.to_thread(_auto_reject_stale)
            if summary is not None:
                run.summary = summary
    except JobAlreadyRunningError as e:
        logger.warning(f"Scheduler skipped: {e}")


def _delete_old_skipped_jobs() -> str | None:
    """The job clean-up's database work, blocking (run on a thread): its run summary, or None when it is switched off."""
    db = SessionLocal()
    try:
        setting = db.query(Setting).filter(Setting.key == "job_archive_after_days").first()
        days = int(setting.value) if setting and setting.value else 0
        if days <= 0:
            return None

        from backend.models.db import Job
        cutoff = datetime.now(timezone.utc) - timedelta(days=days)
        old_jobs = db.query(Job).filter(Job.status == "skip", Job.discovered_at < cutoff).all()
        count = len(old_jobs)
        for j in old_jobs:
            db.delete(j)
        if count:
            db.commit()
            logger.info(f"Job cleanup: deleted {count} skipped jobs (>{days} days)")
        return f"{count} skipped job{'' if count == 1 else 's'} deleted (>{days}d old)"
    finally:
        db.close()


async def run_job_cleanup_auto():
    """Auto-delete old skipped jobs if job_archive_after_days > 0."""
    from backend.job_monitor import tracked_run, JobAlreadyRunningError
    try:
        async with tracked_run("job_cleanup", "scheduler") as run:
            summary = await asyncio.to_thread(_delete_old_skipped_jobs)
            if summary is not None:
                run.summary = summary
    except JobAlreadyRunningError as e:
        logger.warning(f"Scheduler skipped: {e}")


async def check_scrape_health(since=None):
    """Alert via Telegram if any scraper has failed 3+ times consecutively.
    With `since`, only a source that ran at or after it can alert: a source that
    stopped running (a paused search) keeps its last three rows forever."""
    from backend.models.db import ScrapeLog
    db = SessionLocal()
    try:
        q = db.query(ScrapeLog.source).distinct()
        if since is not None:
            q = q.filter(ScrapeLog.ran_at >= since)
        sources = q.all()
        alerts = []
        for (source,) in sources:
            recent = db.query(ScrapeLog).filter(
                ScrapeLog.source == source
            ).order_by(ScrapeLog.ran_at.desc()).limit(3).all()
            # `is_warning` is wider than this alert: since #17 it also marks a run where one
            # board returned nothing while the others delivered. That belongs in the run
            # summary and the health panel, not in an hourly page; here a run counts as bad
            # only when it failed outright or found nothing at all.
            if len(recent) >= 3 and all(r.error or not (r.jobs_found or 0) for r in recent):
                alerts.append(source)

        if alerts:
            try:
                from backend.notifier.telegram import _send_message, _is_enabled, _get_chat_id
                if _is_enabled():
                    chat_id = _get_chat_id()
                    if chat_id:
                        msg = "\u26a0\ufe0f Scrape health alert:\n" + "\n".join(f"\u2022 {s}: 3 consecutive failures/empty results" for s in alerts)
                        await _send_message(chat_id, msg)
            except Exception as e:
                logger.error(f"Failed to send scrape health alert: {e}")
    finally:
        db.close()


async def run_db_backup():
    """Run pg_dump and keep max 5 backup files."""
    from backend.job_monitor import tracked_run, JobAlreadyRunningError
    try:
        async with tracked_run("db_backup", "scheduler") as run:
            import subprocess
            import glob
            import os
            from backend.config import DATABASE_URL
            from urllib.parse import urlparse

            backup_dir = "/app/backups"
            os.makedirs(backup_dir, exist_ok=True)

            timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
            backup_file = f"{backup_dir}/jobnavigator_{timestamp}.sql"

            parsed = urlparse(DATABASE_URL)

            env = os.environ.copy()
            env["PGPASSWORD"] = parsed.password or ""

            # On a thread: pg_dump runs for minutes, and the worker's loop must keep ticking (worker_liveness.py).
            result = await asyncio.to_thread(
                subprocess.run,
                ["pg_dump", "-h", parsed.hostname, "-p", str(parsed.port or 5432),
                 "-U", parsed.username, "-d", parsed.path.lstrip("/"),
                 "-f", backup_file],
                env=env, capture_output=True, text=True, timeout=BACKUP_TIMEOUT_SECONDS
            )

            if result.returncode != 0:
                logger.error(f"pg_dump failed: {result.stderr}")
                return

            logger.info(f"Database backup created: {backup_file}")

            backups = sorted(glob.glob(f"{backup_dir}/jobnavigator_*.sql"))
            pruned = 0
            while len(backups) > 5:
                oldest = backups.pop(0)
                os.remove(oldest)
                pruned += 1
                logger.info(f"Removed old backup: {oldest}")

            size_mb = os.path.getsize(backup_file) / (1024 * 1024)
            run.summary = f"Snapshot {size_mb:.0f} MB -> {os.path.basename(backup_file)}"
            if pruned:
                run.summary += f" - {pruned} old pruned"
    except JobAlreadyRunningError as e:
        logger.warning(f"Scheduler skipped: {e}")


