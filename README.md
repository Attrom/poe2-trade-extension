# PoE2 Trade Mod Filter

Browser extension (Chrome, Brave, Edge) for the Path of Exile 2 trade site, [pathofexile.com/trade2](https://www.pathofexile.com/trade2).

## Features

- **Mod groups per item category.** With an Item Category selected, "+ Add Stat Filter" gets groups at the top listing every stat that can roll on that category: Base Prefix, Base Suffix, Other Prefix, Other Suffix (essence, desecrated and other special mods) and Other (corruption enchants and augments).
- **Mod groups per base.** With an item base selected (or a unique, through its base), the groups only list stats that base can roll. For example, a Champion Helm (str/dex) gets no energy shield mods, and element-locked wands and staves only get their own element.
- **Tier picker.** Stat filter rows get a Tier button that fills MIN for the chosen tier, including "(Local)" stats. Inclusive uses the tier's lowest roll; Strict starts just above the best roll of every lower tier.
- **Bases in the item search.** With an Item Category selected, the "Search Items" dropdown gets a "<Category> · Bases" group with that category's normal bases (no uniques), highest required level first, on a tinted background. For the gem categories (Skill Gem, Support Gem, Meta Gem, Any Gem) the group lists every gem of that kind by name.
- **"~" pre-typed in search boxes.** Clicking a search box types "~", the trade site's word-order-free match, so "~life maximum" finds "# to maximum Life". The box then holds only the "~": the item search's current name is cleared, ready for a new one.
- **Search bookmarks.** A side panel on the left lets you save the current search (or bulk exchange) into folders and folders inside folders (each bookmark shows a picture of its item, taken from the search's results when the page shows them or from a price check), open it (in the league picked at the top right of the panel, from the site's own list; until you pick one, the league you are on), rename it (F2 on a bookmark or folder under the mouse), update it to the current search, drag up or down to reorder or move it (drop on a folder to put it inside, on the top edge of a folder to put it before), swipe it left or right to delete it (Undo brings it back), and export the folders you tick to a file or import one. Rest the mouse on a button for a moment to see what it does (the Tooltips switch at the bottom turns this off). Bookmarks are stored in the browser's extension storage, so clearing the site's data doesn't remove them.
- **Multi live search in one tab.** The live button ((•)) on a folder opens a new tab behind the current one (the focus stays where it is) that runs all of its searches live, those in its subfolders included (bulk exchanges are skipped, up to 20). The first search uses the site's own live search; the others get their own live connection, and their hits appear in the same result list with a coloured edge per search, matching the bookmark rows. The tab you pressed it in stays as it was, and its button shows the live search running; press it again there or in the live tab, or stop live search on the site, to end it. If the extension can't open the tab (for example in a page left open across an extension reload), the page opens it itself, in front; if the browser blocks that, it runs in the current tab instead. The same button on a search bookmark runs just that search live (with its max price) the same way. Changing a bookmark of the running folder (max price, added, removed) applies right away. While it runs, every item fetch of the tab, the site's own included, waits for a slot in one budget kept under the site's fetch limits and shared by all tabs, with the site's own fetches first, so a "too many requests" reply can't stop the live search; in very busy searches some hits can be skipped.
- **Travel to Hideout without aiming.** During a live search, the newest result's "Travel to Hideout" button is drawn big over the site's logo at the top of the window, always in the same spot, so the mouse can rest there. It is the site's own button, only moved: the extension never clicks anything, so every click is your own mouse click. After you press it, it stays on that item for 10 seconds, so the second click asked for when an item is in demand ("In demand. Teleport anyway?") goes to the same item. With live searches in several tabs of one window, the tab with the newest find (one with a Travel to Hideout button) becomes the tab shown, so alt-tabbing to the browser always shows the latest one (the "Auto focus" switch in the live band turns this off for a tab: its finds then don't switch to it). The browser window is never brought to the front. A trade tab you are on (live or not) is only left when it is not in use: not within 10 seconds of pressing Travel to Hideout, not while a mouse button is down, and not while you type in it. Any other page you are on (a video, say) is always left. Extra live connections of a multi live search pass on the site's request for click details on Travel to Hideout, exactly as the site's own connection does.
- **Live band.** While a tab runs a live search, a band at the top of the page shows how long it has been running, how many listings it found (all searches of a multi live search together) and the cheapest of them in its own currency (compared in divines with poe.ninja values of the league), plus the tab's Auto focus switch. The count starts when the live search starts, survives a reload of the same live search, and starts over when it stops or another live search opens in the tab.
- **Max price per bookmark.** Every search bookmark has a max price for its live searches (0 = none, the default). Click the number to change it, and click the currency icon to switch between Exalted Orb Equivalent (exalt with ≈), Exalted or Divine Orbs (exalt and divine, price in exalts), Chaos Orb, Divine Orb (the default) and Mirror of Kalandra; right click goes back. Opening a bookmark normally never uses it; its live searches always do, unless it is 0.
- **Price check per bookmark.** The price next to a search bookmark's name is the average of its cheapest listings, 1 for every 15 matches (at least 1, at most 4), shown in the most valuable of their currencies, divines or exalts whose average is at least 1, with at most 2 decimals (hover for the listings and how long ago). It is kept until you click it again to refresh. Each check is one search sorted by price plus one item fetch, with currencies valued in divines from poe.ninja for the league in use; a currency poe.ninja doesn't list for that league (such as Mirror of Kalandra in an older league) gets its value from another league on poe.ninja, and when there is none and the cheapest listings are all in that currency, the average is shown in it. Checks run one at a time and keep to a small share of the site's search limits (at most 1 per 5 s, 6 per minute and 20 per 5 minutes across tabs); when the site reports you are near a limit, or a check would have to wait long, it is refused and the button briefly shows the wait instead. The round arrow on a folder checks the prices of all its searches (those in its subfolders included) one at a time, 20 seconds apart (a check refused for the search limits is tried again after its wait); press it again to stop. Next to it, the folder shows how long ago its oldest price was checked. Every check with a price is also added to a price log kept in the extension's storage (bookmark name, league, price in the currency shown, its value in divines, date and time); "Export price points data" (in the Export view, next to Cancel) saves the whole log as a CSV file. Clear next to it deletes the log after a second click within 4 seconds ("Sure?").
- **Taller dropdowns.** The stat and item search dropdowns use 75% of the window height instead of 300px.

## Install

**Windows:** download this repository (Code > Download ZIP), unzip it and double-click `install.bat`. It puts the latest version in `%LOCALAPPDATA%\PoE2TradeModFilter`, finds Brave, Chrome or Edge, and walks you through the two clicks the browser requires (Developer mode, Load unpacked) with the right text already on your clipboard. The unzipped folder can be deleted afterwards. Run `install.bat` again any time to update.

Browsers don't let scripts add extensions on their own, so those two clicks can't be skipped.

**Manually:**

1. Download this repository (Code > Download ZIP) and unzip it somewhere permanent.
2. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`).
3. Turn on Developer mode.
4. Click "Load unpacked" and pick the folder that contains `manifest.json`.
5. Refresh the trade site.

After updating the files, press the reload icon on the extension card and refresh the trade tab.

## Updating mod data

```
python tools/build_data.py
```

This rewrites `mods.js` from the poe2db item-class pages listed on [poe2db.tw/us/Modifiers](https://poe2db.tw/us/Modifiers), plus game spawn weights from [repoe-fork](https://repoe-fork.github.io/poe2/) for base-specific exclusions. Downloads are cached in `tools/cache/` for 24 hours. New poe2db pages are printed as "unused pages" and need adding to the `CAT` map in the script.

Stats are matched against the trade site's own stat list in the browser at runtime, so renamed trade stats are picked up without a rebuild.

## Notes

- Parent categories (Any Weapon, Any Armour, ...) show the union of their child categories. Tiers are only offered for a single category or base.
- Unarmed, fishing rods, gems and currency have no poe2db mod pool, so no groups appear for them.

## Credits

Mod data from [poe2db.tw](https://poe2db.tw) and [repoe-fork](https://github.com/repoe-fork/repoe-fork). This project is not affiliated with or endorsed by Grinding Gear Games.
