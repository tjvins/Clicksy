import { Hono } from "hono";
import type { AppEnv } from "./env";

/**
 * Google Picker page the Mac app opens in the system sign-in browser, where the owner's Google session lives
 * (an embedded web view has no Google session, so the Picker refuses there). Settings arrive in the URL fragment,
 * which browsers never send to the server, so the owner's Google token never reaches this Worker or its logs.
 * The page only ever redirects to the Mac app's own scheme, with the picked folder's id and name
 */
export const pickerRoute = new Hono<AppEnv>();

pickerRoute.get("/", () => {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  return new Response(renderPickerPage(nonce), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      // strict-dynamic lets Google's loader add the Picker scripts it needs; nothing else may run
      "Content-Security-Policy": [
        "default-src 'none'",
        `script-src 'nonce-${nonce}' 'strict-dynamic' https:`,
        "frame-src https://docs.google.com https://*.google.com",
        "connect-src https://*.google.com https://*.googleapis.com",
        "img-src https: data:",
        "style-src 'unsafe-inline' https://*.gstatic.com https://fonts.googleapis.com",
        "font-src https://fonts.gstatic.com",
        "base-uri 'none'",
        "frame-ancestors 'none'",
      ].join("; "),
    },
  });
});

function renderPickerPage(nonce: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Choose your studio folder</title>
<style>body{font:14px -apple-system,system-ui,sans-serif;margin:0;display:flex;align-items:center;justify-content:center;height:100vh;color:#57606a}</style></head>
<body><p id="status">Opening Google Picker…</p>
<script nonce="${nonce}">
(function () {
  var status = document.getElementById("status");
  function fail(text) { status.textContent = "Google Picker did not open: " + text; }
  var cfg;
  try { cfg = JSON.parse(decodeURIComponent(location.hash.slice(1))); } catch (e) { cfg = null; }
  history.replaceState(null, "", location.pathname);
  // Only the Mac app's own Google redirect scheme, so this page cannot be used to send picks anywhere else
  if (!cfg || typeof cfg.token !== "string" || !/^com\\.googleusercontent\\.apps\\.[a-z0-9-]+$/.test(cfg.scheme || "")) {
    return fail("this page opens only from phOS");
  }
  function finish(docs) { location.href = cfg.scheme + ":/picked?files=" + encodeURIComponent(JSON.stringify(docs)); }
  function openPicker() {
    try {
      // Folders only: phOS reads every Google Sheet inside the one the owner chooses
      var view = new google.picker.DocsView(google.picker.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true)
        .setMimeTypes("application/vnd.google-apps.folder");
      new google.picker.PickerBuilder()
        .addView(view).setTitle("Choose the folder with your studio sheets")
        .setOAuthToken(cfg.token).setDeveloperKey(cfg.key).setAppId(cfg.appId).setOrigin(location.origin)
        .setCallback(function (data) {
          if (data.action === google.picker.Action.PICKED) finish(data.docs.map(function (d) { return { id: d.id, name: d.name }; }));
          if (data.action === google.picker.Action.CANCEL) finish([]);
        }).build().setVisible(true);
    } catch (e) { fail(e.message || String(e)); }
  }
  var script = document.createElement("script");
  script.src = "https://apis.google.com/js/api.js";
  script.onload = function () { gapi.load("picker", { callback: openPicker, onerror: function () { fail("Google's Picker library did not load"); } }); };
  script.onerror = function () { fail("Google's script did not load. Check your connection"); };
  document.body.appendChild(script);
})();
</script></body></html>`;
}
