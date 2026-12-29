---
title: Pressure sensor field trial
subtitle: Results from twelve sites, March to August
author: Quality Engineering
date: September 2026
brand: larkfield
header: Field trial report
number-sections: true
---

# Summary

Eleven of twelve sites stayed inside the ±0.25% band for the whole trial. Site 7 drifted
after a water leak and was back in band once the seal was replaced. See @tbl:sites and
the [test plan](https://example.com/plan).

::: tip
Order the revised seal (part `LK-204B`) for every outdoor unit before winter.
:::

# Results

| Site | Readings | Mean error | In band |
|:-----|---------:|-----------:|:-------:|
| 1 to 6 | 41,208 | 0.08% | yes |
| 7 | 6,911 | 0.61% | no |
| 8 to 12 | 34,530 | 0.11% | yes |

: Mean error by site. {#tbl:sites}

## Drift model

Error grows with the square root of exposure time,

$$ e(t) = e_0 + k\sqrt{t}, \qquad k = 0.013\ \%/\sqrt{\text{day}} $$ {#eq:drift}

so @eq:drift predicts a year in band for a dry housing.

```python
def in_band(error, limit=0.25):
    return abs(error) <= limit
```
