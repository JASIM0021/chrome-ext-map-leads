# Chrome Web Store Listing — NexbotX Leads Generator

> Last Updated: 2026-07-06

## Store Listing

**Extension Name**
NexbotX Leads Generator

**Short Description**
Automatically extract business leads from Bing Maps & Google Maps with live progress, and export to CSV or Excel.

**Detailed Description**
NexbotX Leads Generator is an automated tool designed to help businesses, sales professionals, and marketers build prospect lists from Bing Maps and Google Maps. It simplifies lead generation by crawling map results and extracting critical business details.

Key Features:
- Automatic Maps Search & Parsing: Scrape contact information, business names, addresses, phone numbers, and websites from Bing Maps and Google Maps searches.
- Live Progress Tracker: Monitor the scraping progress in real time via an embedded progress indicator.
- Multi-Source Integration: Scrape maps and match them with LinkedIn profile search results to build rich contact records.
- Easy Lead Export: Save your generated lead databases directly to CSV or Excel format with one click.
- Integrated Email Campaigns: Send outreach emails directly to the extracted leads using an integrated local SMTP configuration helper.

How to Use:
1. Open Google Maps or Bing Maps in your browser.
2. Search for the category of businesses you want to extract (e.g. "Dentists in Miami").
3. Click the NexbotX Leads Generator extension icon in your toolbar.
4. Click "Start Extracting" to begin harvesting business listings.
5. Watch the crawler work in real-time, then click "Export" to download your spreadsheet.

Privacy and Data Security:
NexbotX Leads Generator processes all extracted lead data locally on your device. Your prospect lists are stored directly inside your browser's local storage and are never uploaded to any remote server or shared with third parties.

**Category**
Productivity

**Single Purpose**
Automatically extracts business leads and contact details from Bing Maps and Google Maps searches.

**Primary Language**
English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `icons/icon128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 | ⬜ Not created | |
| Screenshot 2 [RECOMMENDED] | 1280×800 | ⬜ Not created | |
| Small Promo Tile [RECOMMENDED] | 440×280 | ⬜ Not created | |

### Screenshot Notes
- **Screenshot 1**: Showing the extension popup interface overlaying a Google Maps search, with lead counters populated.
- **Screenshot 2**: Showing the active extraction progress bar and live-updating list view in Google Maps.
- **Screenshot 3**: Export page showing the list of leads in tabular format and the "Export to CSV/Excel" buttons.

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `tabs` | permissions | Used to query active maps search tabs and coordinate script injections. |
| `storage` | permissions | Used to store extracted leads locally on the user's browser storage. |
| `scripting` | permissions | Required to execute the scraper content script programmatically on maps search pages. |
| `activeTab` | permissions | Grants temporary tab access to execute operations when the user clicks the extension icon. |
| `clipboardWrite` | permissions | Allows users to copy lead detail fields (emails, phone numbers) directly to their clipboard. |
| `alarms` | permissions | Used to schedule background intervals for email campaigns or rate-limited extraction steps. |
| `windows` | permissions | Required to focus and manage maps search and export windows. |
| `https://www.bing.com/*` | host_permissions | Enables lead extraction and DOM parsing on Bing Maps search results pages. |
| `https://*.bing.com/*` | host_permissions | Required to scrape subdomains associated with Bing Maps services. |
| `https://www.google.com/maps/*` | host_permissions | Enables lead extraction and DOM parsing on Google Maps search results pages. |
| `https://maps.google.com/*` | host_permissions | Enables lead extraction on alternate Google Maps domain configurations. |
| `https://*.google.com/*` | host_permissions | Needed to handle redirect patterns and regional maps configurations on Google domains. |
| `https://*/*` | host_permissions | Allows the extension to check target business web pages extracted from maps to scan for emails. |
| `http://*/*` | host_permissions | Allows the extension to check HTTP target business websites to scan for email contacts. |

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL**
https://github.com/JASIM0021/chrome-ext-map-leads/blob/main/PRIVACY.md

## Distribution

**Visibility**: Public
**Regions**: All regions
**Pricing**: Free

## Developer Info

**Publisher Name**
NexbotX

**Contact Email**
support@nexbotx.com

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 2.0.0 | 2026-07-06 | Renamed to NexbotX Leads Generator, updated logo, and prepared metadata for CWS release. | Draft |
