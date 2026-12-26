# Privacy Policy

**Übermensch** (Chrome extension)

Last Updated: December 26, 2026

Übermensch collects nothing. It has no server of its own, no analytics, no ads and no tracking.
This policy explains what the extension reads, where that goes, and how long it is kept.

## What the extension does

Übermensch shows the Google Drive folder of the open Google Docs, Sheets or Slides file next to the
file's title, for example "My Drive › Projects › 2026", each folder a link to Google Drive. It
does this only after you turn on "Access to Google Docs" in its settings and then click
"Show folder" next to a title and sign in with Google.

It also takes full-page screenshots: when you choose "Capture full page" on the toolbar icon's
right-click menu or press its keyboard shortcut, it captures the whole page of that tab, top to
bottom, as one image (a very tall page as several), and shows it in a new tab where you can
download or copy it.

## What it reads

- **From the Docs page:** the file id and account number in the page address, and the email
  address of the signed-in Google account as Google's account button shows it, used to ask Google
  for the right account. The extension never reads the document's content.
- **From Google's Drive API** (`www.googleapis.com`), with your own sign-in: metadata of the open
  file and of each folder above it, and nothing else. Exactly these fields: id, name, parent folder
  ids, shared drive id, the owners' display names and the file type
  (`fields=id,name,parents,driveId,owners(displayName),mimeType`); and the email address of the
  account a sign-in belongs to. It never requests file content.
- **For a full-page screenshot:** only the tab you started it on, and only at that moment. The
  extension scrolls that page one screen at a time and takes a picture of each screen
  (`chrome.tabs.captureVisibleTab`); while it does, fixed and sticky elements are moved or hidden so
  that they appear once, and afterwards the page's styles and scroll position are put back. For this
  it looks, inside the page, at how the page is laid out (the size, place and style of its parts,
  and whether its pictures have loaded), and it compares some of the page's text and
  pictures with those a moment before, to notice when the page has moved: that never leaves the
  page. It takes the page's title and address, to show them with the screenshot and to name the file
  after the title and the time, and nothing else.

## Sign-in

Sign-in uses Google's own sign-in page in a Chrome window (`chrome.identity.launchWebAuthFlow`),
for the account the document is open in. Übermensch asks for one permission only,
`drive.metadata.readonly` ("See information about your Google Drive files"). It receives an
access token from Google, which expires after about an hour. Sign-in only ever starts from your
click, never when a page loads.

## Where it is kept, and for how long

- The access token and the email address of its account are kept in Chrome's session storage, which
  lives in memory only: they are never written to disk or synced, and they are gone when Chrome
  closes. Once the token has expired it is no longer used. "Sign out" in the settings forgets both
  at once, together with that account's folder names.
- What Google answers about a folder (the fields above) is kept in the same session storage, so that
  it is not requested again on every page. It is used for at most 10 minutes, the id of your My
  Drive for 30, and then read again. It may stay in memory after that, but it is gone when Chrome
  closes, when you sign out, or when you click "Clear cached folder names" in the settings.
- The open file itself is read each time: when its page loads, whenever you come back to the page,
  and when you move between its toolbar and its text. Nothing about it is stored.
- A full-page screenshot, with the page's title and address and the time, is kept in memory only:
  by the extension for the moment it takes the screenshot's tab to open, then by that tab alone,
  until it closes, reloads or goes to another page. The extension writes it to no file and no
  storage. (If the computer runs short of memory, Chrome itself may hold images in a temporary file
  of its own, which goes after the tab is closed.) A screenshot leaves the extension only when you
  click Download (a file in your downloads) or Copy (the clipboard). An incognito tab is never
  captured, so nothing of it is kept outside incognito. While a screenshot is taken, the number
  Chrome gives its tab is in the session storage too, so that the icon can be cleared if the capture
  is cut short.
- One preference, the default quality of screenshots, is kept in Chrome's sync storage, so it
  follows your Chrome profile like any Chrome setting. Nothing else is stored in Chrome's local or
  sync storage.

## Where data goes

Screenshots never leave your device: they are not uploaded, not sent to the developer and not
sent to Google. The only network requests the extension makes are for the Drive path, and only to
Google: they go to `accounts.google.com` (sign-in) and
`www.googleapis.com` (the Drive API), with your own token. Nothing is sent to the developer or to
anyone else. Nothing is sold, used for advertising or analytics, or used to determine
creditworthiness. Google's handling of your account is covered by Google's own privacy policy.

The use of information received from Google APIs will adhere to the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use)
and the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
including the Limited Use requirements.

## Permissions

- `identity`: Google sign-in from your click on "Show folder".
- `storage`: the in-memory session storage for the token and the short cache, and Chrome's sync
  storage for the one screenshot preference (the default quality).
- `scripting`: registering the extension's packaged script on docs.google.com once you grant
  access, and adding it to Docs tabs already open at that moment or when the extension updates.
  When you turn access off, it is taken out of open tabs too. For a full-page screenshot it also
  runs the packaged scroll steps in the tab you capture.
- `activeTab`: access to the one tab you are on, granted by Chrome when you click the toolbar
  icon, choose "Capture full page" or press its shortcut, until that tab goes to another site or
  closes. Übermensch uses it only to take the screenshot. Chrome shows no warning for it at install.
- `contextMenus`: the "Capture full page" item on the toolbar icon's right-click menu.
- `https://docs.google.com/*` (optional, asked for only when you turn on "Access to Google Docs",
  removable there): lets that script show the folder path next to the title of Docs, Sheets and
  Slides files.

No remote code is loaded; everything that runs is packaged with the extension.

## Children

Übermensch is not directed at children and collects no personal information from anyone.

## Changes

A change to this policy is published on this page with a new date above.

## Contact

Questions and requests: https://github.com/thilllon/tabinet/issues
