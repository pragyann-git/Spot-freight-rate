"""Generate a synthetic spot freight auction dataset for the static demo."""

from __future__ import annotations

import csv
import math
import random
from datetime import date, timedelta
from pathlib import Path


ROUTES = {
    "asia_europe": {
        "label": "Shanghai to Rotterdam",
        "base": 28600,
        "markup": 1.28,
        "fuel_bias": 0.08,
        "distance_nm": 10500,
    },
    "pacific": {
        "label": "Singapore to Los Angeles",
        "base": 27300,
        "markup": 1.25,
        "fuel_bias": 0.06,
        "distance_nm": 7600,
    },
    "middle_east_africa": {
        "label": "Jebel Ali to Mombasa",
        "base": 17100,
        "markup": 1.31,
        "fuel_bias": 0.04,
        "distance_nm": 2300,
    },
    "south_america_europe": {
        "label": "Santos to Antwerp",
        "base": 22800,
        "markup": 1.29,
        "fuel_bias": 0.05,
        "distance_nm": 5300,
    },
    "us_asia": {
        "label": "Houston to Busan",
        "base": 25700,
        "markup": 1.26,
        "fuel_bias": 0.07,
        "distance_nm": 9300,
    },
}

VESSELS = {
    "feeder": {"label": "Feeder", "multiplier": 0.72, "handling": 680},
    "handy": {"label": "Handysize", "multiplier": 0.90, "handling": 820},
    "panamax": {"label": "Panamax", "multiplier": 1.00, "handling": 980},
    "neo_panamax": {"label": "Neo-Panamax", "multiplier": 1.18, "handling": 1240},
}

RISK = {
    "conservative": {"clearance": 0.54, "target_margin": 0.035, "required_margin": 0.12, "max_over_median": 0.065},
    "balanced": {"clearance": 0.57, "target_margin": 0.055, "required_margin": 0.09, "max_over_median": 0.085},
    "aggressive": {"clearance": 0.61, "target_margin": 0.075, "required_margin": 0.075, "max_over_median": 0.11},
}


def clamp(value: float, low: float, high: float) -> float:
    return min(high, max(low, value))


def volume_factor(teu: int) -> float:
    return clamp(0.76 + math.sqrt(teu / 950) * 0.24, 0.82, 1.28)


def percentile(values: list[float], p: float) -> float:
    ordered = sorted(values)
    idx = clamp((len(ordered) - 1) * p, 0, len(ordered) - 1)
    lo = math.floor(idx)
    hi = math.ceil(idx)
    mix = idx - lo
    return ordered[lo] * (1 - mix) + ordered[hi] * mix


def base_procurement_cost(route_key: str, vessel_key: str, volume: int) -> float:
    return ROUTES[route_key]["base"] * VESSELS[vessel_key]["multiplier"] * volume_factor(volume)


def default_customer_charge(
    route_key: str,
    vessel_key: str,
    volume: int,
    day: int,
    demand: float,
    congestion: float,
    weather: float,
    bunker: float,
) -> float:
    route = ROUTES[route_key]
    base = base_procurement_cost(route_key, vessel_key, volume)
    market_adjusted_cost = base * market_pressure(route_key, day, demand, congestion, weather, bunker)
    return round((market_adjusted_cost * route["markup"] * 1.045) / 250) * 250


def market_pressure(route_key: str, day: int, demand: float, congestion: float, weather: float, bunker: float) -> float:
    route = ROUTES[route_key]
    weekday_lift = 1.045 if 0 < day < 6 else 0.99
    return weekday_lift * (1 + 0.42 * demand + 0.24 * congestion + 0.17 * weather + (0.18 + route["fuel_bias"]) * bunker)


def operating_cost(route_key: str, vessel_key: str, volume: int) -> float:
    vessel = VESSELS[vessel_key]
    route = ROUTES[route_key]
    admin = 780 + vessel["handling"]
    paperwork = max(320, volume * 1.35)
    distance_buffer = route["distance_nm"] * 0.018
    return admin + paperwork + distance_buffer


def carrier_bids(
    route_key: str,
    vessel_key: str,
    volume: int,
    competitors: int,
    day: int,
    demand: float,
    congestion: float,
    weather: float,
    bunker: float,
    rng: random.Random,
) -> list[float]:
    base = base_procurement_cost(route_key, vessel_key, volume)
    mean = base * market_pressure(route_key, day, demand, congestion, weather, bunker)
    sigma = 0.105 + demand * 0.045 + congestion * 0.025 + weather * 0.018
    bids = []
    for _ in range(competitors):
        draw = math.exp(math.log(mean) + sigma * rng.gauss(0, 1))
        bids.append(clamp(draw, base * 0.9, base * 1.85))
    return sorted(bids)


def evaluate(row_rng: random.Random, scenario: dict[str, float | int | str | bool]) -> dict[str, float | str]:
    route_key = str(scenario["route"])
    vessel_key = str(scenario["vessel"])
    risk_key = str(scenario["risk"])
    risk = RISK[risk_key]
    volume = int(scenario["volume"])
    competitors = int(scenario["competitors"])
    day = int(scenario["day"])
    demand = float(scenario["demand"])
    congestion = float(scenario["congestion"])
    weather = float(scenario["weather"])
    bunker = float(scenario["bunker"])
    revenue = float(scenario["customer_rate"])

    bids = carrier_bids(route_key, vessel_key, volume, competitors, day, demand, congestion, weather, bunker, row_rng)
    clearing = percentile(bids, risk["clearance"])
    median = percentile(bids, 0.5)
    service_cost = operating_cost(route_key, vessel_key, volume)
    required_profit = revenue * risk["required_margin"]
    profit_cap = revenue - service_cost - required_profit
    pressure_nudge = demand * 0.008 + congestion * 0.006 + max(0, weather - 0.55) * 0.012
    target_bid = clearing * (1 + (row_rng.random() - 0.5) * 0.014) * (1 + risk["target_margin"] + pressure_nudge)
    overpay_cap = max(clearing * 0.985, median * (1 + risk["max_over_median"]))
    cap = max(0, min(profit_cap, overpay_cap, 90000))
    recommended = max(0, min(target_bid, cap))
    expected_profit = revenue - recommended - service_cost
    too_low_to_win = recommended < clearing * 0.99
    pass_auction = too_low_to_win or expected_profit < required_profit
    spread = max(clearing * (0.045 + weather * 0.025), 620)
    z = (recommended - clearing) / spread
    win_probability = 0.04 if pass_auction else clamp(0.08 + 0.84 / (1 + math.exp(-1.6 * z)), 0.06, 0.95)

    return {
        "clearing_price_usd": clearing,
        "optimized_bid_usd": recommended,
        "do_not_cross_usd": cap,
        "expected_profit_usd": expected_profit,
        "win_probability": win_probability,
        "action": "Pass" if pass_auction else "Bid",
    }


def build_rows(count: int = 160) -> list[dict[str, str | int | float]]:
    rng = random.Random(5027)
    route_keys = list(ROUTES)
    vessel_keys = list(VESSELS)
    risk_keys = list(RISK)
    rows: list[dict[str, str | int | float]] = []
    start = date(2026, 1, 1)

    for idx in range(count):
        route_key = route_keys[idx % len(route_keys)]
        vessel_key = vessel_keys[(idx + idx // 5) % len(vessel_keys)]
        demand = clamp(0.2 + rng.random() * 0.76 + math.sin(idx / 11) * 0.08, 0.08, 0.98)
        congestion = clamp(0.12 + rng.random() * 0.78, 0.04, 0.96)
        weather = clamp(0.04 + rng.random() * 0.64, 0.02, 0.88)
        bunker = clamp(0.22 + rng.random() * 0.7, 0.08, 0.98)
        volume = round(260 + rng.random() * 1900)
        competitors = 4 + int(rng.random() * 5)
        risk_key = risk_keys[idx % len(risk_keys)]
        customer_rate = default_customer_charge(route_key, vessel_key, volume, idx % 7, demand, congestion, weather, bunker)
        customer_rate = round(customer_rate * (0.96 + rng.random() * 0.12) / 50) * 50
        scenario = {
            "route": route_key,
            "vessel": vessel_key,
            "volume": volume,
            "competitors": competitors,
            "day": idx % 7,
            "demand": demand,
            "congestion": congestion,
            "weather": weather,
            "bunker": bunker,
            "risk": risk_key,
            "customer_rate": customer_rate,
        }
        result = evaluate(random.Random(10000 + idx), scenario)
        rows.append(
            {
                "date": (start + timedelta(days=idx)).isoformat(),
                "route": ROUTES[route_key]["label"],
                "vessel_class": VESSELS[vessel_key]["label"],
                "teu_volume": volume,
                "demand_index": round(demand, 3),
                "congestion_index": round(congestion, 3),
                "weather_risk": round(weather, 3),
                "bunker_pressure": round(bunker, 3),
                "competitor_count": competitors,
                "customer_charge_usd": round(customer_rate, 2),
                "clearing_price_usd": round(result["clearing_price_usd"], 2),
                "optimized_bid_usd": round(result["optimized_bid_usd"], 2),
                "do_not_cross_usd": round(result["do_not_cross_usd"], 2),
                "expected_profit_usd": round(result["expected_profit_usd"], 2),
                "win_probability": round(result["win_probability"], 3),
                "action": result["action"],
            }
        )

    return rows


def main() -> None:
    out_path = Path(__file__).resolve().parents[1] / "data" / "synthetic_spot_rates.csv"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    rows = build_rows()
    with out_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)
    print(f"Wrote {len(rows)} rows to {out_path}")


if __name__ == "__main__":
    main()
