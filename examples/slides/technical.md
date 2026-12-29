---
title: Tidewatch
lang: en
subtitle: A streaming detector for sensor drift
author: Lena Varga
slides: true
numberSections: false
---

## Why drift is hard

Sensors do not fail; they wander. A detector sees $x_t = \mu_t + \varepsilon_t$ and has to say when $\mu_t$ moved, not when $\varepsilon_t$ was large.[^1]

- **False alarms** cost a site visit each, about 3 hours
- **Late alarms** let a week of bad readings into the archive
- Thresholds that work in March fail in July, because $\sigma$ follows the temperature

[^1]: The noise is close to Gaussian on 212 of the 220 stations we looked at.

## The statistic

We keep a running sum of standardized residuals and reset it at zero:

$$
S_t = \max\left(0,\; S_{t-1} + \frac{x_t - \hat\mu}{\hat\sigma} - k\right), \qquad \text{alarm when } S_t > h
$$ {#eq:cusum}

::: {.theorem title="Expected delay" #thm:delay}
For a shift of $\delta$ standard deviations, the expected delay of [@eq:cusum] is at most $\dfrac{h}{\delta - k} + 1$ samples.
:::

## Data flow

```mermaid
flowchart LR
  A[Station] --> B[Ingest]
  B --> C{Gap?}
  C -- no --> D[Standardize]
  C -- yes --> E[Interpolate]
  E --> D
  D --> F[Cumulative sum]
  F --> G[(Alarms)]
```

## The core loop

```python
def detect(samples, mean, std, k=0.5, h=5.0):
    """Yield the index of every upward shift."""
    s = 0.0
    for t, x in enumerate(samples):
        s = max(0.0, s + (x - mean) / std - k)
        if s > h:
            yield t      # raise an alarm
            s = 0.0      # and start over
```

`k` is half the shift worth finding; `h` sets the false-alarm rate.

## Results on 220 stations

| Method | Recall | | Delay (h) | |
|---|---:|---:|---:|---:|
| | summer | winter | summer | winter |
| Threshold | 0.61 | 0.48 | 19.2 | 27.5 |
| Moving average | 0.74 | 0.66 | 14.0 | 16.8 |
| Tidewatch (ours) | **0.93** | **0.91** | **5.1** | **5.6** |

: Recall and delay by season {#tbl:results}

## How a station behaves

```mermaid
stateDiagram-v2
  [*] --> Quiet
  Quiet --> Watching: S > 0
  Watching --> Quiet: S = 0
  Watching --> Alarm: S > h
  Alarm --> Quiet: reset
```

- Most stations are quiet 97% of the time
- As [@tbl:results] shows, winter is no harder than summer
- See [the statistic](#the-statistic) for how $S$ is kept

## Three regimes, derived

$$
\begin{aligned}
\mathbb{E}[S_t - S_{t-1}] &= \delta - k \\
\mathrm{ARL}_0 &\approx \frac{e^{2kh} - 2kh - 1}{2k^2} \\
\mathrm{ARL}_1 &\approx \frac{h}{\delta - k}
\end{aligned}
$$

> [!TIP]
> Choose $k = \delta/2$ first, then $h$ for one false alarm a year.
