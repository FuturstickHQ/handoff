/* Applies the saved theme before first paint to avoid a flash of the wrong palette. */
/* global window, document */
(function () {
  try {
    var raw = localStorage.getItem("fosi-drop-settings");
    var theme = "dark";
    if (raw) {
      var parsed = JSON.parse(raw);
      theme = (parsed && parsed.state && parsed.state.theme) || "dark";
    }
    if (theme === "system") {
      theme = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    }
    document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "light" ? "#f4f6f9" : "#07090d");
  } catch {
    document.documentElement.dataset.theme = "dark";
  }
})();
