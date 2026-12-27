# ADR-0033: Countries in campaign reports, from DB-IP Lite

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** analytics ("geography in reports"). The owner chose DB-IP Lite.

## Context

Marketers want to know where their readers are. Opens and clicks arrive with an IP address, which
Mailora has never stored (ADR-0012). A country is coarse enough to keep without identifying anyone,
if the address itself is dropped at once.

## Decision

- **Data:** DB-IP's "IP to Country Lite" database (CC BY 4.0), as its monthly CSV (`.csv` or
  `.csv.gz`). The operator downloads it and names it in `GEOIP_COUNTRY_DB`; Mailora does not fetch
  it. Unset, nothing is looked up and reports show no countries.
- **In memory:** the API reads the file once at start-up into typed arrays (about 711 000 ranges:
  1.6 s, a 60 MB peak while loading, then about 20 MB) and finds an address by binary search. A
  configured file that cannot be read stops the start, rather than quietly reporting nothing.
  Ranges marked `ZZ` (unknown) and malformed ranges are skipped. A line with other than three
  columns (DB-IP's city file, say, whose third column is the continent) refuses the whole file, as
  do overlapping ranges, more than 1.5 million ranges or 5 million lines, and a line over 200
  characters.
- **Captured, then dropped:** when an open or click arrives, the request's address (after
  `TRUST_PROXY`) is looked up and only the two-letter country is passed to
  `app_record_email_event` (an optional argument, so the previous release keeps working during an
  update or after a rollback), stored in `email_events.country`. The address is never stored or
  logged.
- **People only:** no country for Apple's privacy proxy or for scanners (including a click
  reclassified as a scanner seconds after sending): their address is not the reader's. The
  database enforces it (`email_events_country`: a code, and only on a person's event).
- **Reported:** `campaign_stats.countries` counts distinct people per country from their opens and
  clicks. The report shows the 10 largest by name (the browser's own country names), the rest
  summed, labelled as estimated. The report CSV has a country section.
- **Attribution:** wherever countries appear (the report, the CSV), "IP geolocation by DB-IP"
  links to https://db-ip.com, as the licence asks.

## Consequences

- A person who opens from several countries counts once in each.
- VPNs, mobile networks and corporate proxies place people where their connection leaves, not where
  they are; the report says "by where their connection came from".
- Countries go stale as address blocks move: the operator replaces the file monthly and restarts
  the API. Events keep the country found when they arrived.
- Opens and clicks before this change, or while no file is set, have no country.
- A country with its time, per recipient, is pseudonymous personal data, like the device and mail
  app: it is removed with the campaign or the contact. On a very small campaign a country total can
  point to one person.
