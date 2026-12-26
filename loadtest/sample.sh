#!/usr/bin/env bash
# Samples memory and CPU of the Mailora containers into a CSV until stopped,
# about every 2 s (one `docker stats --no-stream` call takes about that long):
#   loadtest/sample.sh results/run.csv &   ...   kill %1
set -euo pipefail
out="${1:?usage: $0 <out.csv>}"
mkdir -p "$(dirname "$out")"
echo "time,container,cpu_percent,mem_mib,mem_limit_mib,pids" > "$out"
while true; do
  now="$(date -u +%H:%M:%S)"
  docker stats --no-stream --format '{{.Name}},{{.CPUPerc}},{{.MemUsage}},{{.PIDs}}' \
    mailora-postgres-1 mailora-api-1 mailora-worker-1 mailora-nginx-1 |
    awk -F, -v t="$now" '
      function mib(v) {
        if (v ~ /GiB/) { sub(/GiB/, "", v); return v * 1024 }
        if (v ~ /MiB/) { sub(/MiB/, "", v); return v + 0 }
        if (v ~ /KiB/) { sub(/KiB/, "", v); return v / 1024 }
        sub(/B/, "", v); return v / 1048576
      }
      {
        split($3, m, " / "); cpu = $2; sub(/%/, "", cpu)
        printf "%s,%s,%s,%.1f,%.0f,%s\n", t, $1, cpu, mib(m[1]), mib(m[2]), $4
      }' >> "$out" || echo "sample.sh: a sample failed at $now (is a container down?)" >&2
done
