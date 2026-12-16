import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CompanySchema } from "@/lib/schemas/company";
import { CompanyDetails } from "./company-details";

const company = (more: Record<string, unknown> = {}) => CompanySchema.parse({
  id: "company:acme", name: "Acme", normalisedName: "acme", domain: null, websiteUrl: null, linkedinUrl: null, employeeBand: null,
  hasUsPresence: null, clientType: "UNKNOWN", atsProvider: null, h1b: null, verification: null, ...more,
});

describe("a job's company card (2026-12-10)", () => {
  it("shows what the employer's page stated, then the description's About us, and its website", () => {
    const html = renderToStaticMarkup(<CompanyDetails about="From the description." company={company({
      websiteUrl: "https://www.acme.example.test/", industry: "Banking", size: "1,001-5,000 employees", headquarters: "Atlanta, GA" })} />);
    expect(html).toContain("From the description.");
    expect(html).toContain("Banking");
    expect(html).toContain("1,001-5,000 employees");
    expect(html).toContain("Atlanta, GA");
    expect(html).toContain("acme.example.test");
    expect(html).toContain("(opens in a new tab)");
    expect(renderToStaticMarkup(<CompanyDetails about="From the description." company={company({ about: "From the page." })} />)).toContain("From the page.");
  });

  it("says when it knows nothing, and offers Show more for a long text", () => {
    expect(renderToStaticMarkup(<CompanyDetails about={null} company={company()} />)).toContain("BenchQ has no details about this company yet.");
    const long = renderToStaticMarkup(<CompanyDetails about={"Acme builds banks. ".repeat(40)} company={company()} />);
    expect(long).toContain("Show more");
    expect(long).toContain("aria-expanded=\"false\"");
  });
});
