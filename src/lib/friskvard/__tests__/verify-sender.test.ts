import { describe, expect, it } from "vitest";
import { verifySender } from "../verify-sender";
import { benifexMail, deadDns, epassiMail, forwarded, otherKey, RECIPIENT, resolver } from "./mail-fixtures";

const check = (raw: Buffer, r = resolver) => verifySender(raw, { resolver: r, recipient: RECIPIENT });

describe("verifySender", () => {
  it("godkänner portalernas signerade mejl, även vidarebefordrade", async () => {
    expect(await check(await benifexMail())).toEqual({ result: "verified", provider: "benify" });
    expect(await check(forwarded(await benifexMail()))).toEqual({ result: "verified", provider: "benify" });
    expect(await check(forwarded(await epassiMail()))).toEqual({ result: "verified", provider: "epassi" });
  });

  it("nekar en From-rad utan signatur", async () => {
    expect(await check(await benifexMail({ signing: { unsigned: true } }))).toMatchObject({ result: "unverified", detail: "dkim:none" });
  });

  it("nekar en giltig signatur från en annan domän", async () => {
    const raw = await benifexMail({ signing: { domain: "forfalskare.example", key: otherKey.privateKey as string } });
    expect(await check(raw)).toMatchObject({ result: "unverified" });
  });

  it("nekar fel nyckel för rätt domän", async () => {
    const raw = await benifexMail({ signing: { domain: "benify.com", key: otherKey.privateKey as string } });
    expect(await check(raw)).toMatchObject({ result: "unverified", detail: expect.stringContaining("fail") });
  });

  it("nekar en ändrad brödtext", async () => {
    const raw = (await epassiMail()).toString("latin1");
    const at = raw.lastIndexOf("\r\n--m--") - 20;
    const changed = raw.slice(0, at) + (raw[at] === "A" ? "B" : "A") + raw.slice(at + 1);
    expect(await check(Buffer.from(changed, "latin1"))).toMatchObject({ result: "unverified" });
  });

  it("nekar tillagda rader: extra ämne, mottagare, From eller Content-Type ovanför de signerade", async () => {
    const raw = await epassiMail();
    for (const line of ["Subject: Annat", `To: ${RECIPIENT}`, "From: Epassi <noreply@epassi.se>", 'Content-Type: multipart/mixed; boundary="x"']) {
      const r = await check(Buffer.concat([Buffer.from(`${line}\r\n`), raw]));
      expect(r.result, line).toBe("unverified");
    }
  });

  it("nekar en signatur som inte täcker ämne och mottagare", async () => {
    expect(await check(await epassiMail({ signing: { headerList: ["From", "Date"] } }))).toMatchObject({ result: "unverified" });
  });

  it("nekar ett äkta mejl som är ställt till någon annan", async () => {
    expect(await check(await epassiMail({ to: "annan@leverantor.example" }))).toMatchObject({ result: "unverified", detail: "recipient" });
    expect(await check(await epassiMail({ to: `annan@leverantor.example, ${RECIPIENT}` }))).toMatchObject({ detail: "recipient" });
    expect(await check(await epassiMail({ to: `"${RECIPIENT}" <annan@leverantor.example>` }))).toMatchObject({ detail: "recipient" });
  });

  it("dömer inte när DNS är nere", async () => {
    expect(await check(await benifexMail(), deadDns)).toEqual({ result: "temporary", provider: "benify" });
  });

  it("bryr sig inte om andra avsändare, inte ens hos samma portal", async () => {
    expect(await check(await benifexMail({ from: "Supplier Support <suppliersupport@benify.com>" }))).toEqual({ result: "other" });
    expect(await check(await benifexMail({ from: '"fps@benify.com" <x@forfalskare.example>' }))).toEqual({ result: "other" });
  });
});
