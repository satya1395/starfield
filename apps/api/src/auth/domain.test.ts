import { isPublicEmailDomain } from "@starfield/contracts";
import { describe, expect, it } from "vitest";

describe("domain join", () => {
  it("never treats a free-mail provider as a team domain", () => {
    for (const d of ["gmail.com", "Outlook.com", " icloud.com ", "proton.me"])
      expect(isPublicEmailDomain(d)).toBe(true);
    for (const d of ["acme.com", "example.com", "mail.acme.com"])
      expect(isPublicEmailDomain(d)).toBe(false);
  });
});
