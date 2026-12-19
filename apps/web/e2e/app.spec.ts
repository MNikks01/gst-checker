import { expect, test } from "@playwright/test";

test("check an answer, see the rule behind each verdict, and settle what is left", async ({ page }) => {
  test.setTimeout(60_000);
  const tag = `e2e ${Date.now()}`;
  await page.goto("/");
  await page
    .getByLabel("Answer to check")
    .fill(
      `Cement attracts 28% GST. Interest on late GST is 18% a year. You can claim ITC on your own office building, <img src=x onerror=alert(1)> ${tag}.`,
    );
  await page.getByLabel("Question it answers").fill(tag);
  const answer = page.locator("form", { has: page.getByLabel("Answer to check") });
  await answer.getByLabel("Law as of").fill("2016-01-01");
  await answer.getByLabel("Law as of").fill("2026-12-01");
  await answer.getByRole("button", { name: "Check it" }).click();

  const claim = (text: string) => page.getByRole("listitem").filter({ hasText: text });
  await expect(claim("Cement attracts 28% GST")).toContainText("Contradicted", { timeout: 30_000 });
  await expect(claim("Cement attracts 28% GST")).toContainText("Out of date: this was the rule until 21 September 2025.");
  await expect(claim("Cement attracts 28% GST")).toContainText("“Cement is taxed at 18% GST”");
  await expect(claim("Interest on late GST")).toContainText("Supported");
  // Pasted text is shown as text, never as HTML.
  await expect(claim(tag)).toContainText("<img src=x onerror=alert(1)>");
  await expect(claim(tag)).toContainText("Needs review");

  await page.goto("/queue");
  while (!(await claim(tag).count())) await page.getByRole("link", { name: "Next" }).click();
  const open = claim(tag);
  await open.getByText("Decide", { exact: true }).click();
  await open.getByLabel("Contradicted").check();
  await open
    .getByLabel("Rule that decides it")
    .selectOption({ label: "Blocked credit: building immovable property (CGST Act, section 17(5)(c) and (d))" });
  await open.getByLabel("Quote from the rule").fill("Input tax credit is available on every building");
  await open.getByLabel("Your name").fill("E2E Reviewer");
  await open.getByRole("button", { name: "Record decision" }).click();
  await expect(open.getByRole("status")).toHaveText("The quote must be copied word for word from the rule");
  await expect(open.getByLabel("Your name")).toHaveValue("E2E Reviewer");
  await open.getByLabel("Quote from the rule").fill("goods or services used to build immovable property on one's own account");
  await open.getByRole("button", { name: "Record decision" }).click();
  await expect(claim(tag)).toHaveCount(0);

  await page.getByRole("link", { name: "Reviewed" }).click();
  await expect(claim(tag)).toContainText("Decided by E2E Reviewer");
  await claim(tag).getByRole("link", { name: "See the whole check" }).click();
  await page.getByText("Delete this check").click();
  await page.getByRole("button", { name: "Delete for good" }).click();
  await expect(page.getByRole("heading", { name: "Is this GST answer right?" })).toBeVisible();
  await expect(page.getByRole("link", { name: tag })).toHaveCount(0);
});

test("ask a question, and look up what a rule used to say", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Question", { exact: true }).fill("What is the turnover limit for e-invoices?");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.getByText(/exceeded ₹5 crore/).first()).toBeVisible({ timeout: 30_000 });

  await page.goto("/rules?q=e-invoice&asOf=2023-01-10");
  await page.getByRole("link", { name: "Who must issue e-invoices" }).click();
  await expect(page.getByText(/exceeded ₹10 crore/)).toBeVisible();
  await expect(page.getByText("No longer in force")).toHaveCount(3);
  await expect(page.getByText("Not tax advice.")).toBeVisible();
});

test("every page sends its security headers", async ({ request }) => {
  const headers = (await request.get("/")).headers();
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["content-security-policy"]).toContain("frame-ancestors");
});
