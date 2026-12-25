# CFO Unit Economics Report — Tomato AI Platform (`INR`)

> **Computed directly via Python** matching `founder-cfo/unit_economics.py` formulas from `founder/numbers.json` (`2026-12-25`). All costs except competitor benchmarks are `[EST]` projections. Revenue excludes 18% GST. Not financial, tax, or legal advice — confirm with a CA before spending real money.

## CFO's Note
- **Margin:** At the original **₹49,000/org-mo** hypothesis, contribution per org is **₹42,520 (86.8%)** and net margin at 10 orgs/mo is **48.0%**. At the Board-recommended **₹1,25,000/org-mo** regulated-VPC tier, contribution rises to **₹1,18,520 (94.8%)** and net margin at 10 orgs/mo reaches **79.6%**.
- **Line to watch:** **Enterprise sales ramp & founder support hours**, not cloud COGS. At ₹49k/mo, a 10% price drop pushes break-even from **4.47 -> 5.05 orgs/mo** and delays payback from **month 9 -> month 10**.
- **Cash needed before payback:** **₹1,35,000** startup + early burn during months 1–4 until cumulative profit turns positive (approx. **₹4.5L–₹5.5L** cash buffer recommended at ₹49k pricing vs **~₹2.5L–₹3.0L** at ₹1.25L pricing).
- **Board check:** Both Offers (`>₹1L/mo`) and Monopoly (`>₹49k/mo`) flagged ₹49k/mo as underpriced for VPC enterprise sales.

## Side-by-Side Model Comparison (1–12 orgs linear ramp, 30 orgs/mo capacity)

| Scenario | Price (₹/mo) | Var Cost (₹) | Contribution | Fixed/mo (₹) | Break-even (orgs/mo) | Net Margin @ 10 orgs | Year 1 Revenue (₹) | Year 1 Op Profit (₹) | After Startup (₹) | Payback Month |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Original Hypothesis | ₹49,000 | ₹6,480 | ₹42,520 (86.8%) | ₹1,90,000 | 4.47 | 48.0% | ₹38,22,000 | ₹10,36,560 | ₹9,01,560 | Month 9 |
| Original (`-10%` price) | ₹44,100 | ₹6,480 | ₹37,620 (85.3%) | ₹1,90,000 | 5.05 | 42.2% | ₹34,39,800 | ₹6,54,360 | ₹5,19,360 | Month 10 |
| Board-Revised VPC Tier | ₹1,25,000 | ₹6,480 | ₹1,18,520 (94.8%) | ₹1,90,000 | 1.60 | 79.6% | ₹97,50,000 | ₹69,64,560 | ₹68,29,560 | Month 3 |
| Revised (`-10%` price) | ₹1,12,500 | ₹6,480 | ₹1,06,020 (94.2%) | ₹1,90,000 | 1.79 | 77.3% | ₹87,75,000 | ₹59,89,560 | ₹58,54,560 | Month 4 |

> **Honest caveat:** These figures assume 1 new paying org per month starting Month 1 (an aggressive ramp for an unvalidated product) and exclude extra hiring beyond 2 lean founders and enterprise payment gateway fees scaling linearly at ₹1.25L (~₹1,520 extra). Re-run `founder/numbers.json` after real design-partner quotes!
