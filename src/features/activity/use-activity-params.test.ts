import { describe, expect, it } from "vitest";
import { toBackendId } from "@/lib/api/dto/demo-ids";
import { parseActivityParams, serializeActivityParams } from "./use-activity-params";

const parse = (query: string) => parseActivityParams(new URLSearchParams(query));

describe("Activity URL ids (issue #155)", () => {
  it("keeps a seeded person's fixture id, which the people list uses", () => {
    expect(parse("person=user_adnan&team=user_adnan").person).toBe("user_adnan");
    expect(parse("team=user_adnan").team).toBe("user_adnan");
  });

  it("turns a seeded UUID typed by hand into its fixture id, so it matches the list", () => {
    expect(parse(`person=${toBackendId("user_adnan")}`).person).toBe("user_adnan");
  });

  it("keeps any other UUID and drops what is neither", () => {
    const live = "0b6f7c1e-3d2a-4c55-9a8e-1f2d3c4b5a69";
    expect(parse(`candidate=${live}`).candidate).toBe(live);
    expect(parse("person=user_nobody").person).toBeUndefined();
    expect(parse("person=not-an-id").person).toBeUndefined();
  });
});

describe("the Super Admin's Activity URL ids (issue #155)", () => {
  it("keeps a seeded firm, and the seeded Super Admin for Your actions", () => {
    expect(parse("firm=firm_hts").firm).toBe("firm_hts");
    expect(parse(`firm=${toBackendId("firm_hts")}`).firm).toBe("firm_hts");
    expect(parse("person=padm_sana").person).toBe("padm_sana");
  });
});

describe("the Activity URL's time zone and Extension filter (decided 2026-12-01)", () => {
  it("keeps tz=ist or tz=firm and drops anything else", () => {
    expect(parseActivityParams(new URLSearchParams("tz=firm")).tz).toBe("firm");
    expect(parseActivityParams(new URLSearchParams("tz=ist")).tz).toBe("ist");
    expect(parseActivityParams(new URLSearchParams("tz=utc")).tz).toBeUndefined();
    expect(serializeActivityParams(parseActivityParams(new URLSearchParams("tz=firm")))).toBe("tz=firm");
  });

  it("keeps the Extension actor kind", () => {
    expect(parseActivityParams(new URLSearchParams("type=EXTENSION")).type).toBe("EXTENSION");
  });
});
