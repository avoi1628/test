# DORA Status Extractor — browser extension

A read-only Microsoft Edge / Google Chrome extension for extracting statistics from the authenticated Artemeon session.

## Functions

- Extract visible list records from:
  - Schutzbedarfsfeststellungen
  - Soll-/Ist-Abgleiche (SiKo)
  - Maßnahmen
- Crawl paginated result lists.
- Extract SiKo detail metrics:
  - workflow status
  - processing percentage
  - total requirements
  - completed requirements
  - outstanding requirements
  - Abweichungen
  - risk score
  - linked measures
- Crawl stored SiKo detail links.
- Extract individual Abweichung rows after their selectors are configured.
- Capture same-page JSON API responses for technical discovery.
- Export CSV and JSON files.
- Export a summary CSV with status distributions, SiKos with Abweichungen, total Abweichungen and measure timing.

The extension uses the browser's existing authenticated session. It does not store a username or password and does not bypass SSO or MFA.

## Installation in Microsoft Edge

1. Unzip the package.
2. Open `edge://extensions`.
3. Enable **Developer mode**.
4. Select **Load unpacked**.
5. Select the unzipped `dora_browser_extension` folder.
6. Open the Artemeon application and click the extension icon.

For Chrome, use `chrome://extensions` and the same **Load unpacked** process.

A managed corporate browser may block unpacked extensions. Obtain client approval before installation or extraction.

## Host restriction

The extension is restricted in `manifest.json` to:

```text
https://aarealbank.artemeon.de/*
```

Change both occurrences in `manifest.json` when the approved target host differs, then reload the extension.

## First configuration

The photographs show the application structure, but they do not expose the underlying HTML selectors. Configure them once in the extension panel.

For each area:

1. Navigate to the relevant list.
2. Choose the area in the extension.
3. Use **Pick** beside **Result row** and click one complete result row.
4. Use **Pick** for title, status, due date, detail link and next-page button.
5. Select **Test**.
6. Confirm that the row count and title preview are correct.
7. Select **Save settings**.

The selector picker provides a starting selector. Review it when the tool uses generated or unstable CSS classes. Prefer attributes such as:

```css
[data-testid="result-row"]
[aria-label="Nächste Seite"]
a[href*="securityConceptOverview"]
```

## Extracting lists

- **Extract page** reads the currently visible result page.
- **Crawl pages** repeatedly extracts rows and clicks the configured next-page button.
- **Current area CSV** downloads the stored rows for the selected area.

Apply the correct business filters before extraction, including the decision on whether only the latest Schutzbedarfsfeststellung or SiKo version is in scope.

## Extracting SiKo details

The extension contains heuristics for the visible summary terms, including:

- `Bearbeitungsstand in Prozent`
- `Gesamt`
- `Vollständig ausgefüllt`
- `noch auszufüllen`
- `Abweichungen`
- `Risiko-Score`
- `Maßnahmen`

For reliable extraction, replace empty entries in **Scalar selectors as JSON** with selectors from the actual detail page.

Example structure:

```json
{
  "title": "h1",
  "status": "[data-testid='approval-status']",
  "progress_percent": "[data-testid='progress-percent']",
  "total_requirements": "[data-testid='requirements-total']",
  "completed_requirements": "[data-testid='requirements-complete']",
  "outstanding_requirements": "[data-testid='requirements-open']",
  "deviations": "[data-testid='deviation-count']",
  "risk_score": "[data-testid='risk-score']",
  "linked_measures": "[data-testid='measure-count']"
}
```

After extracting the SiKo list, **Crawl stored SiKo details** navigates through the collected detail URLs. Progress is shown on the extension icon. The process returns to the original list after completion.

## Extracting individual Abweichungen and associated risks

Configure the deviation selectors on a SiKo page containing deviations:

```json
{
  "row": "[data-testid='deviation-row']",
  "category": "[data-testid='deviation-category']",
  "requirement": "[data-testid='deviation-requirement']",
  "risk": "[data-testid='linked-risk']",
  "measure": "[data-testid='linked-measure']"
}
```

The exact selectors must be confirmed against the client's version. When risk or measure relationships are only returned through an API and are not present in the DOM, use API discovery.

## API discovery

1. Select **Start** under **API discovery**.
2. Reload the application or navigate through the relevant lists and detail pages.
3. Apply filters and open records with Abweichungen, linked risks and measures.
4. Select **Stop**.
5. Select **Export JSON**.

The file contains captured JSON responses and their URLs. It can be used to replace DOM scraping with a more stable, approved API extraction method.

Only 50 responses are retained, and each response body is capped. Clear the data after analysis.

## Exports

- `dora-schutzbedarf-....csv`
- `dora-siko-....csv`
- `dora-massnahmen-....csv`
- `dora-siko-details-....csv`
- `dora-abweichungen-....csv`
- `dora-summary-....csv`
- `dora-network-....json`
- `dora-extract-....json`

## Measure timing

The panel contains a reporting date, a due-soon horizon and a configurable list of completed measure statuses. Measures are classified as:

- `Completed`
- `Overdue`
- `Due soon`
- `On track`
- `No due date`

Confirm the client's official status mapping before using these figures.

## Validation

Before using the output in reporting:

1. Reconcile extracted record counts to the UI totals.
2. Validate each workflow status against a small sample.
3. Verify that `Freigegeben` is treated as workflow completion, not as proof that no Abweichung exists.
4. Reconcile SiKo summary counts to individual Abweichung rows.
5. Confirm the reporting rule for latest versus historical versions.
6. Calculate overdue/on-track measures from a fixed reporting date outside the extension, unless the tool exposes a definitive timeliness status.

## Security controls

- Keep the extension read-only.
- Obtain explicit client approval.
- Use approved client storage for exports.
- Do not export risk descriptions to an unapproved environment.
- Clear captured network data after selector/API analysis.
- Review the source code before installation.
