# Analytics

Mailora reports what recipients' mail apps and mail servers report back. It cannot see whether an
email landed in the inbox or the spam folder.

## Overview

**Overview** (the first page in the menu) shows the main figures for a **Date range**, each compared
with the period before: emails sent, open and click rates, bounce, unsubscribe and complaint rates,
active subscribers and contacts, with charts of emails sent and people who opened and clicked per
day. See [Getting started](./getting-started.md#find-your-way-around).

**Automation activity** shows, for the same period, how many contacts entered an automation, how
many finished (and how many left early), how many failed, and how many are in one now. Below are
the five automations most contacts entered, with how many of those contacts have completed so far,
and their emails sent and the people who opened and clicked them since each was published. When no contact went through an automation, it says so.
**Recent activity** includes automations being published, paused and resumed.

## Reports

**Reports** compares campaigns and audiences over a **Date range**.

![Reports](../screenshots/analytics/reports.png)

- **Campaign performance**: each campaign that started sending in the period, with sent, opened,
  clicked, bounced and unsubscribed. Tick up to 4 campaigns to compare them side by side. **Export
  CSV** downloads the table.
- **Audiences**: how many are subscribed now, how many joined and left in the period, and the open
  and click rates of campaigns sent to each audience.

## One campaign

A campaign's own page has its full report: figures, engagement over time, clicks per link, devices
and mail apps, countries (when your server has a country database), and each recipient's activity. See [Campaigns](./campaigns.md#after-sending).

## About the figures

- **Opens and clicks are estimates of people.** Apple Mail Privacy Protection loads images for the
  reader whether or not they read the email, and security scanners click links. Mailora leaves those
  out of the estimated figures and shows them separately. Some people block images, so opens can
  also be undercounted; a click always counts as an open.
- **Rates** of opens and clicks are of emails that did not bounce. Bounce, complaint and
  unsubscribe rates are of emails sent.
- Figures refresh every few minutes. Times show in your browser's time zone.
- Mailora does not record recipients' IP addresses. When your server has a country database,
  it keeps only the country an open or click came from, and only for people (not Apple's privacy
  proxy or link scanners). A VPN or a work network can place someone elsewhere, so countries are
  estimates too. Country data: IP geolocation by [DB-IP](https://db-ip.com).
