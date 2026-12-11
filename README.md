# Golf GPS

An offline golf GPS for iPhone: front/center/back yardages, shot tracking, a scorecard, a course builder and JSON export. Plain HTML, CSS and JavaScript with no build step. Hosted on GitHub Pages.

## Files

```
golf-gps/
├── index.html          page layout
├── style.css           all styling (light and dark)
├── app.js              the app: map, GPS, shots, scorecard, builder, export
├── geo.js              distance maths (Haversine, front/back of green, tiles)
├── db.js               IndexedDB helper: courses, holes, rounds, shots
├── sw.js               service worker (offline cache)
├── manifest.json       install settings
├── courses/
│   ├── index.js        list of built-in courses (add new ones here and in sw.js)
│   ├── albany.js       Albany Golf Club (9)
│   ├── lubbock-cc.js, meadowbrook-canyon.js, rawls.js
│   └── acc-north.js, acc-south.js, maxwell.js, shady-oaks.js
└── icons/
    ├── icon.svg
    ├── icon-180.png    iPhone home screen icon
    └── icon-512.png
```

## Put it on GitHub Pages

1. On github.com, click **New repository**. Name it `golf-gps` and make it **Public** (Pages is free for public repos).
2. Click **uploading an existing file** and drag in everything from this folder, including the `courses` and `icons` folders. Commit.
   - Using git instead:
     ```
     cd golf-gps
     git init && git add . && git commit -m "Golf GPS"
     git branch -M main
     git remote add origin https://github.com/YOUR-USERNAME/golf-gps.git
     git push -u origin main
     ```
3. In the repo, go to **Settings → Pages**. Under *Build and deployment*, set Source to **Deploy from a branch**, then Branch **main**, folder **/ (root)**. Save.
4. After about a minute the site is live at `https://YOUR-USERNAME.github.io/golf-gps/`.

## Install on iPhone

1. Open that link in **Safari**. It has to be Safari for Add to Home Screen.
2. Allow location when asked.
3. Tap **Share → Add to Home Screen → Add**.
4. Open it once from the home screen while you have signal. That stores everything for offline use.
5. Optional: Setup → Satellite on → **Download imagery for this course**. This saves the map tiles before you leave home.

If location gets blocked: **Settings → Privacy & Security → Location Services → Safari Websites → While Using**.

## Updating

Edit the files and push. The app picks up the new version the next time it opens with signal. If you change the list of files, bump `SHELL = 'gg-shell-v1'` in `sw.js` to `v2`.

## Analyzing in Python

Export JSON from Setup or the Scorecard (it opens the iOS share sheet: AirDrop it or save it to Files).

```python
import json, pandas as pd
d = json.load(open("golf-gps-2026-12-10.json"))
shots = pd.DataFrame(d["shots"])
holes = pd.DataFrame(d["holes"])[["course_id", "no", "par"]]

# Each shot runs from (from_lat, from_lon) to where the ball ended (lat, lon); distance_yd is that gap.
# Shot 1 on a hole starts at the tee.
print(shots.groupby("club")["distance_yd"].agg(["count", "mean", "median", "max"]).round(0))

# Scorecard rows
rows = [{"round_id": r["id"], "date": r["started"][:10], "hole_no": int(n), **s}
        for r in d["rounds"] for n, s in r["scores"].items()]
card = pd.DataFrame(rows).merge(holes, left_on="hole_no", right_on="no", how="left")
```

## Adding courses

- **Walk it:** Setup → Map a new course. On each tee or green, stand on the spot and tap Tee / Front / Center / Back. For the most accurate front and back numbers, walk the edge of the green tapping **+ Green edge** every few steps.
- **From imagery:** turn Satellite on, then in the builder tap the map to drop a pin before pressing a button.
- **Import GeoJSON:** greens as polygons with `golf=green`, holes as lines from tee to green with `golf=hole` and `ref` = hole number (`par` is optional). Many courses are already mapped in OpenStreetMap, and you can also export from ArcGIS Pro.

## Notes

- iOS doesn't give web apps GPS while the screen is off. Turn on **Screen on** during a round, or open the app at each shot.
- Phone GPS is usually accurate to 3–5 yards. The ± number at the bottom shows the current accuracy.
- Course data © OpenStreetMap contributors (ODbL). Imagery is Esri World Imagery. It's fine for personal use with attribution; check Esri's terms before using it for anything more.
