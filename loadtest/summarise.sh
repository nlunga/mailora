#!/usr/bin/env bash
# Peak and average memory and CPU per container from a sample.sh CSV.
set -euo pipefail
awk -F, 'NR > 1 {
  n[$2]++; cpu[$2] += $3; if ($3 > maxcpu[$2]) maxcpu[$2] = $3
  if ($4 > maxmem[$2]) maxmem[$2] = $4; mem[$2] += $4; lim[$2] = $5
}
END {
  printf "%-20s %9s %9s %9s %9s %7s\n", "container", "mem peak", "mem avg", "limit", "cpu peak", "cpu avg"
  for (c in n) printf "%-20s %7.0f M %7.0f M %7.0f M %8.0f%% %6.0f%%\n", c, maxmem[c], mem[c] / n[c], lim[c], maxcpu[c], cpu[c] / n[c]
}' "${1:?usage: $0 <run.csv>}"
