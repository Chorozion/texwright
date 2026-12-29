---
title: "Everything at once: the annual operating review of the Brightwater Cooperative, its nine regional depots, the river fleet and the shared workshop, with every appendix the auditors asked for in the spring"
lang: en
slides: true
---

## Forty points the committee wants to see

- North depot: replace the oldest pump before the frost
- River fleet: agree a new fuel contract
- Workshop: train two more fitters
- Grain store: publish the maintenance calendar
- Ferry office: close the open audit points
- South depot: review the lease and its break clause
- Training yard: count the spare parts twice a year
- Fuel dock: replace the oldest pump before the frost
- North depot: agree a new fuel contract
- River fleet: train two more fitters
- Workshop: publish the maintenance calendar
- Grain store: close the open audit points
- Ferry office: review the lease and its break clause
- South depot: count the spare parts twice a year
- Training yard: replace the oldest pump before the frost
- Fuel dock: agree a new fuel contract
- North depot: train two more fitters
- River fleet: publish the maintenance calendar
- Workshop: close the open audit points
- Grain store: review the lease and its break clause
- Ferry office: count the spare parts twice a year
- South depot: replace the oldest pump before the frost
- Training yard: agree a new fuel contract
- Fuel dock: train two more fitters
- North depot: publish the maintenance calendar
- River fleet: close the open audit points
- Workshop: review the lease and its break clause
- Grain store: count the spare parts twice a year
- Ferry office: replace the oldest pump before the frost
- South depot: agree a new fuel contract
- Training yard: train two more fitters
- Fuel dock: publish the maintenance calendar
- North depot: close the open audit points
- River fleet: review the lease and its break clause
- Workshop: count the spare parts twice a year
- Grain store: replace the oldest pump before the frost
- Ferry office: agree a new fuel contract
- South depot: train two more fitters
- Training yard: publish the maintenance calendar
- Fuel dock: close the open audit points

## Sixty depots

| Depot | Region | Vehicles | Uptime | Note |
|---|---|---|---|---|
| Depot 01 | North | 12 | 90.0% | on plan |
| Depot 02 | East | 19 | 91.3% | waiting for parts |
| Depot 03 | South | 26 | 92.6% | new manager since May |
| Depot 04 | West | 33 | 93.9% | audit in November |
| Depot 05 | North | 17 | 95.2% | on plan |
| Depot 06 | East | 24 | 96.5% | waiting for parts |
| Depot 07 | South | 31 | 97.8% | new manager since May |
| Depot 08 | West | 15 | 99.1% | audit in November |
| Depot 09 | North | 22 | 90.5% | on plan |
| Depot 10 | East | 29 | 91.8% | waiting for parts |
| Depot 11 | South | 13 | 93.1% | new manager since May |
| Depot 12 | West | 20 | 94.4% | audit in November |
| Depot 13 | North | 27 | 95.7% | on plan |
| Depot 14 | East | 34 | 97.0% | waiting for parts |
| Depot 15 | South | 18 | 98.3% | new manager since May |
| Depot 16 | West | 25 | 99.6% | audit in November |
| Depot 17 | North | 32 | 91.0% | on plan |
| Depot 18 | East | 16 | 92.3% | waiting for parts |
| Depot 19 | South | 23 | 93.6% | new manager since May |
| Depot 20 | West | 30 | 94.9% | audit in November |
| Depot 21 | North | 14 | 96.2% | on plan |
| Depot 22 | East | 21 | 97.5% | waiting for parts |
| Depot 23 | South | 28 | 98.8% | new manager since May |
| Depot 24 | West | 12 | 90.2% | audit in November |
| Depot 25 | North | 19 | 91.5% | on plan |
| Depot 26 | East | 26 | 92.8% | waiting for parts |
| Depot 27 | South | 33 | 94.1% | new manager since May |
| Depot 28 | West | 17 | 95.4% | audit in November |
| Depot 29 | North | 24 | 96.7% | on plan |
| Depot 30 | East | 31 | 98.0% | waiting for parts |
| Depot 31 | South | 15 | 99.3% | new manager since May |
| Depot 32 | West | 22 | 90.7% | audit in November |
| Depot 33 | North | 29 | 92.0% | on plan |
| Depot 34 | East | 13 | 93.3% | waiting for parts |
| Depot 35 | South | 20 | 94.6% | new manager since May |
| Depot 36 | West | 27 | 95.9% | audit in November |
| Depot 37 | North | 34 | 97.2% | on plan |
| Depot 38 | East | 18 | 98.5% | waiting for parts |
| Depot 39 | South | 25 | 99.8% | new manager since May |
| Depot 40 | West | 32 | 91.2% | audit in November |
| Depot 41 | North | 16 | 92.5% | on plan |
| Depot 42 | East | 23 | 93.8% | waiting for parts |
| Depot 43 | South | 30 | 95.1% | new manager since May |
| Depot 44 | West | 14 | 96.4% | audit in November |
| Depot 45 | North | 21 | 97.7% | on plan |
| Depot 46 | East | 28 | 99.0% | waiting for parts |
| Depot 47 | South | 12 | 90.4% | new manager since May |
| Depot 48 | West | 19 | 91.7% | audit in November |
| Depot 49 | North | 26 | 93.0% | on plan |
| Depot 50 | East | 33 | 94.3% | waiting for parts |
| Depot 51 | South | 17 | 95.6% | new manager since May |
| Depot 52 | West | 24 | 96.9% | audit in November |
| Depot 53 | North | 31 | 98.2% | on plan |
| Depot 54 | East | 15 | 99.5% | waiting for parts |
| Depot 55 | South | 22 | 90.9% | new manager since May |
| Depot 56 | West | 29 | 92.2% | audit in November |
| Depot 57 | North | 13 | 93.5% | on plan |
| Depot 58 | East | 20 | 94.8% | waiting for parts |
| Depot 59 | South | 27 | 96.1% | new manager since May |
| Depot 60 | West | 34 | 97.4% | audit in November |

## Two hundred lines

```typescript
// Inventory service, trimmed for the slide.

export function step1(stock: Stock, order: Order): Stock {
  const line = stock.lines[1];
  if (!line || line.count < order.count) {
    throw new Error("step 1: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 1", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step2(stock: Stock, order: Order): Stock {
  const line = stock.lines[2];
  if (!line || line.count < order.count) {
    throw new Error("step 2: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 2", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step3(stock: Stock, order: Order): Stock {
  const line = stock.lines[3];
  if (!line || line.count < order.count) {
    throw new Error("step 3: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 3", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step4(stock: Stock, order: Order): Stock {
  const line = stock.lines[4];
  if (!line || line.count < order.count) {
    throw new Error("step 4: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 4", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step5(stock: Stock, order: Order): Stock {
  const line = stock.lines[5];
  if (!line || line.count < order.count) {
    throw new Error("step 5: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 5", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step6(stock: Stock, order: Order): Stock {
  const line = stock.lines[6];
  if (!line || line.count < order.count) {
    throw new Error("step 6: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 6", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step7(stock: Stock, order: Order): Stock {
  const line = stock.lines[7];
  if (!line || line.count < order.count) {
    throw new Error("step 7: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 7", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step8(stock: Stock, order: Order): Stock {
  const line = stock.lines[8];
  if (!line || line.count < order.count) {
    throw new Error("step 8: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 8", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step9(stock: Stock, order: Order): Stock {
  const line = stock.lines[0];
  if (!line || line.count < order.count) {
    throw new Error("step 9: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 9", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step10(stock: Stock, order: Order): Stock {
  const line = stock.lines[1];
  if (!line || line.count < order.count) {
    throw new Error("step 10: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 10", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step11(stock: Stock, order: Order): Stock {
  const line = stock.lines[2];
  if (!line || line.count < order.count) {
    throw new Error("step 11: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 11", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step12(stock: Stock, order: Order): Stock {
  const line = stock.lines[3];
  if (!line || line.count < order.count) {
    throw new Error("step 12: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 12", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step13(stock: Stock, order: Order): Stock {
  const line = stock.lines[4];
  if (!line || line.count < order.count) {
    throw new Error("step 13: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 13", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step14(stock: Stock, order: Order): Stock {
  const line = stock.lines[5];
  if (!line || line.count < order.count) {
    throw new Error("step 14: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 14", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step15(stock: Stock, order: Order): Stock {
  const line = stock.lines[6];
  if (!line || line.count < order.count) {
    throw new Error("step 15: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 15", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step16(stock: Stock, order: Order): Stock {
  const line = stock.lines[7];
  if (!line || line.count < order.count) {
    throw new Error("step 16: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 16", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step17(stock: Stock, order: Order): Stock {
  const line = stock.lines[8];
  if (!line || line.count < order.count) {
    throw new Error("step 17: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 17", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step18(stock: Stock, order: Order): Stock {
  const line = stock.lines[0];
  if (!line || line.count < order.count) {
    throw new Error("step 18: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 18", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step19(stock: Stock, order: Order): Stock {
  const line = stock.lines[1];
  if (!line || line.count < order.count) {
    throw new Error("step 19: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 19", { before: line.count, after: next.count });
  return stock.with(next);
}

export function step20(stock: Stock, order: Order): Stock {
  const line = stock.lines[2];
  if (!line || line.count < order.count) {
    throw new Error("step 20: not enough on the shelf");
  }
  const next = { ...line, count: line.count - order.count };
  log.debug("step 20", { before: line.count, after: next.count });
  return stock.with(next);
```

## Words that do not break

The registry key is `HKEY_BRIGHTWATER/regional/depots/north/fleet/engines/hydraulics/pressure/valves/serials` and the chemical is Methionylthreonylthreonylglutaminylarginyltyrosylglutamylserylleucylphenylalanylalanylglutaminylleucyllysylglutamylarginyllysylglutamylglycylalanylphenylalanyl.

## This title is far longer than any title ought to be, since it repeats the whole argument of the slide, names the three people who asked for it, gives the date of the meeting and then apologizes for its own length

- The body starts lower, and the title is smaller

## A long argument

The cooperative bought its first barge in 1974 and has never had a year without a repair. Costs follow the river: a dry summer keeps the fleet at the quay, a wet spring wears out the pumps. We looked at eleven years of invoices and found that two depots account for half of the unplanned work.

Those two depots share a workshop, a foreman and a supplier, so we cannot say which of the three is the cause. We propose to change one at a time, starting with the supplier, because that contract ends in March. If the numbers do not move by midsummer, the workshop is next.

The committee asked whether a new barge would be cheaper. It would not: at the present interest rate the loan costs more each year than the repairs we would avoid, and the old barge has no buyer. A second-hand engine, on the other hand, pays for itself in about three seasons.

None of this touches the people. Every fitter stays, and two apprentices start in the autumn whatever the committee decides about the engine, the supplier or the workshop.
