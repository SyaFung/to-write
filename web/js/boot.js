// Early error capture for diagnostics (kept tiny; does not render anything unless the app crashes).
window.__twErrors = [];
window.addEventListener("error", function (e) {
  var msg = (e && e.message) || "script error";
  var src = (e && e.filename) ? " @ " + e.filename + ":" + e.lineno + ":" + e.colno : "";
  window.__twErrors.push(msg + src);
  console.error("[To Write]", msg, src);
});
window.addEventListener("unhandledrejection", function (e) {
  var r = e && e.reason;
  var msg = r && (r.stack || r.message) ? (r.stack || r.message) : String(r);
  window.__twErrors.push(msg);
  console.error("[To Write] unhandled:", msg);
});
