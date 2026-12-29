---
title: "Title of the Talk"
lang: en
subtitle: "One line that says what the audience gets"
author: [Speaker Name]
date: today
slides: true
toc: true
---

::: notes
Speaker notes go in a notes block. They are not printed on the slide.
:::

# First part

A level 1 heading makes a section slide. This sentence stands under it.

## A level 2 heading starts a slide

- Say one thing per slide
- Keep a list to five or six lines
  - A second level is fine now and then
- Put the detail in the speaker notes

> [!NOTE]
> A callout for the one thing people must remember.

::: notes
Tell the story behind the second point.
:::

## Results in a table

| Measure | Before | After | Change |
|---|---:|---:|---:|
| Orders a day | 140 | 171 | +22% |
| Average reply | 9 h | 3 h | -67% |

## Results in a chart

```chart
type: column
yLabel: Orders a day
labels: true
x: [Jan, Feb, Mar, Apr]
series:
  Orders: [140, 146, 158, 171]
```

# Second part

## Two options

:::: columns
::: {.column width=50%}
### Option one
- Quick to start
- Costs more each year
:::
::: {.column width=50%}
### Option two
- Takes a year
- Cheaper after that
:::
::::

## What people say

> The new process gave us our mornings back.
>
> -- Name, role

## One sentence can be a slide of its own

## Next steps

- [ ] First action, with an owner and a date
- [ ] Second action, with an owner and a date
