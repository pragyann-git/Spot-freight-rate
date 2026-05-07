# SpotRate Guard

SpotRate Guard is a static web dashboard for profit-aware spot freight auction bidding. It translates the old notebook idea into a browser product: simulate carrier asks, estimate a clearing price, cap the bid with a company profit guardrail, and recommend bid/watch/pass.

## What is included

- Static GitHub Pages site: `index.html`, `styles.css`, `app.js`
- Synthetic freight-rate dataset: `data/synthetic_spot_rates.csv`
- Dataset generator: `scripts/generate_synthetic_data.py`
- GitHub Pages workflow: `.github/workflows/pages.yml`

## Data note

The dataset is synthetic. It is generated from route, vessel class, TEU volume, competitor count, demand, port congestion, weather risk, and bunker pressure assumptions. It is useful for a portfolio project and product prototype, not real procurement decisions.

## Local preview

Open `index.html` directly in a browser. No build step is required.

To regenerate the CSV:

```powershell
python scripts/generate_synthetic_data.py
```

## GitHub Pages deployment

1. Create a new GitHub repository.
2. Commit and push this folder to the repository:

```powershell
git config user.name "Your Name"
git config user.email "you@example.com"
git commit -m "Build spot freight auction dashboard"
git remote add origin https://github.com/<your-user>/<your-repo>.git
git branch -M main
git push -u origin main
```

3. In GitHub, open `Settings > Pages` and set the source to `GitHub Actions`.
4. The workflow will publish the site at:

```text
https://<your-user>.github.io/<your-repo>/
```

## Model guardrails

The bid engine follows the old notebook structure in a lighter browser-friendly form:

- Simulated carrier asks use a skewed market distribution.
- The clearing price is estimated from a risk-profile percentile.
- A target bid adds a small margin above clearing to avoid near misses.
- A do-not-cross cap preserves required profit before bidding.
- Profit lock recommends passing if the auction cannot clear profitably.
