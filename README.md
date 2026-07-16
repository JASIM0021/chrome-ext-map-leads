# NexbotX Leads Generator

An advanced, high-performance Chrome Extension built with Manifest V3 designed to scrape and enrich business leads from **Google Maps**, **Bing Maps**, and **LinkedIn**, and synchronize them directly to the **NexBotix** database.

---

## 🚀 Key Features

* **Multi-Source Scraping**:
  * **Google Maps**: Extract business listings, reviews, ratings, category, and websites.
  * **Bing Maps**: Extract details from Bing Search Map listings.
  * **LinkedIn**: Scrape profiles and target contacts.
* **Concurrent Multi-Session Extraction**:
  * Run multiple scraping sessions simultaneously (e.g., scrape *"dentists in Boston"* on Google Maps and *"lawyers in New York"* on Bing Maps in parallel).
  * Unique background session worker pool managing dedicated browser tabs.
* **Smart OSINT Contact Enrichment**:
  * Automatically crawls target business websites.
  * **Dynamic internal link parser**: Scrapes sub-pages (Contact Us, About Us, Privacy Policy, Terms, etc.) for emails and phone numbers.
  * Deep search engine dorking fallbacks (via Google & Bing).
* **AI Outreach Tools**:
  * Direct prompt generator buttons (`GPT`, `CLAUDE`, `PPLX`) built for every lead row.
  * Auto-copies customized outreach prompts to your clipboard and opens the AI platform.
  * Tone localization engine: detects country-specific addresses (e.g., Spain, Germany, France) to request outreach templates written in native language and tone.
* **Direct CRM Integration**:
  * One-click sync database button to upload filtered/selected leads directly to your NexBotix account dashboard.
* **Persistent Session State**:
  * Inputs, delay choices, filters, active tabs, and checked lead rows persist across extension popup closes and browser restarts.

---

## 🛠️ Installation

Follow these steps to run the extension locally in **Developer Mode**:

1. Clone or download this repository to your local machine:
   ```bash
   git clone https://github.com/JASIM0021/nexbotx-leads-generator.git
   cd nexbotx-leads-generator
   ```
2. Open Google Chrome.
3. Navigate to `chrome://extensions/` (or click Chrome Menu ➔ **Extensions** ➔ **Manage Extensions**).
4. Turn on the **Developer mode** toggle in the top-right corner.
5. Click the **Load unpacked** button in the top-left corner.
6. Select the `nexbotx-leads-generator` repository root folder.
7. The extension icon will now appear in your browser toolbar!

---

## 📁 File Structure

* `manifest.json`: Extension Manifest V3 configuration, permissions, and service worker definitions.
* `background.js`: Service worker managing background sessions, state storage, and the concurrent OSINT crawler pool.
* `popup.html` & `popup.js` & `popup.css`: Interactive dashboard UI with search inputs, active sessions, and results table.
* `content.js`: Base content scraper injection framework.
* `content-gmaps.js` & `content-linkedin.js`: Target-specific page parsers.
* `export.js`: Helper script managing Excel and CSV file formatting.
* `mail-proxy.js` & `progress.js`: Internal event stream managers.

---

## 🔒 Privacy & Permissions

This extension operates fully locally on your machine.
* `activeTab` / `scripting`: Injecting elements to parse listings on Maps and LinkedIn.
* `storage`: Persisting leads locally to avoid data loss.
* `clipboardWrite`: Letting you click `COPY` to retrieve the AI outreach prompt.
* `host_permissions`: Reading Google Maps, Bing Maps, and scanning crawled corporate domains.
