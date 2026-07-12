# Chrome Web Store Copy-Paste Reference — NexbotX Leads Generator

Here is the exact copy-paste text for the Developer Dashboard's **Privacy Practices** and **Store Listing** tabs.

---

## 1. Single Purpose Description
> **Field:** Single Purpose
> **Location:** Privacy practices tab

```text
Automatically extracts business leads and contact details from Bing Maps and Google Maps search results.
```

---

## 2. Remote Code Justification
> **Field:** Remote Code Use Justification
> **Location:** Privacy practices tab

```text
This extension does not use or execute any remote code. All scripts, styling, and markup are fully bundled and execute locally within the extension package.
```

---

## 3. API Permissions Justifications
> **Field:** Permissions Justification
> **Location:** Privacy practices tab

### `activeTab`
```text
Used to obtain temporary security access to the active map page tab when the user clicks the extension's icon, allowing the popup to display page-specific progress and actions.
```

### `alarms`
```text
Used to manage background timing events for the scraper's execution intervals, preventing UI blocking and scheduling mail outreach operations.
```

### `clipboardWrite`
```text
Enables the user to copy extracted lead contact details (such as emails, phone numbers, and addresses) to their system clipboard directly from the UI.
```

### `scripting`
```text
Required to programmatically inject the scraper content script into active map search tabs (Google Maps/Bing Maps) to extract HTML elements representing business listings.
```

### `storage`
```text
Used to persist scraped lead data (business name, rating, phone, email, website) locally on the user's device so that leads are not lost when closing the browser or extension popup.
```

### `tabs`
```text
Allows the extension to read the URL and title of the user's current tab to identify whether they are on a Google Maps or Bing Maps page, and to update progress in the background.
```

---

## 4. Host Permissions Justification
> **Field:** Host Permissions Justification
> **Location:** Privacy practices tab

```text
The extension requires host permissions for Google Maps (https://*.google.com/*, https://maps.google.com/*) and Bing Maps (https://*.bing.com/*) to scrape search result pages. It also requires generic host permissions (https://*/*, http://*/*) to allow scanning target business websites (found on map listings) to check for public contact details and emails locally on the user's device.
```

---

## 5. Data Usage Compliance Certification
> **Field:** User Data Policy Compliance
> **Location:** Bottom of the Privacy practices tab

**Select the following checkboxes:**
- [x] **Establishment of trust**: I certify that the use of data complies with the Chrome Web Store User Data Policy.
- [x] **No sale of data**: I certify that I will not sell user data to third parties.
- [x] **Primary purpose**: I certify that I will not use user data for purposes that are unrelated to the single purpose.
- [x] **No creditworthiness/lending**: I certify that I will not use user data for creditworthiness or lending.
