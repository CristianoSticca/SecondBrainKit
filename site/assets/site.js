(function () {
  var html = document.documentElement;
  var lang = html.lang === "it" ? "it" : "en";
  /* Remember the reader's explicit choice; on the English home, send Italian browsers to /it/ once. */
  var links = document.querySelectorAll("[data-lang-switch]");
  for (var i = 0; i < links.length; i++) {
    links[i].addEventListener("click", function (e) {
      try { localStorage.setItem("sbk-lang", e.currentTarget.getAttribute("data-lang-switch")); } catch (err) {}
    });
  }
  if (lang === "en") {
    var saved = null;
    try { saved = localStorage.getItem("sbk-lang"); } catch (err) {}
    var prefers = (navigator.languages && navigator.languages[0]) || navigator.language || "";
    if (!saved && /^it\b/i.test(prefers) && !location.hash) { location.replace("it/"); return; }
  }
  var btn = document.getElementById("copy-btn");
  var code = document.getElementById("install-cmd");
  if (!btn || !code) return;
  var label = btn.textContent;
  var text = "git clone https://github.com/CristianoSticca/SecondBrainKit.git && cd SecondBrainKit && ./brain setup";
  function selectText() {
    var r = document.createRange(); r.selectNodeContents(code);
    var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    btn.textContent = btn.getAttribute("data-fallback") || "Press Ctrl+C";
  }
  btn.addEventListener("click", function () {
    var done = function () {
      btn.textContent = btn.getAttribute("data-done") || "Copied";
      setTimeout(function () { btn.textContent = label; }, 1800);
    };
    try { navigator.clipboard.writeText(text).then(done, selectText); } catch (e) { selectText(); }
  });
})();
