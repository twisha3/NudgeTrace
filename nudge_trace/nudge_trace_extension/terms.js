/* Fills in the terms version on terms.html (extension pages do not allow inline scripts). */
(function () {
  "use strict";
  var v = document.getElementById("ver");
  if (v && window.NT) v.textContent = window.NT.TERMS_VERSION;
})();
