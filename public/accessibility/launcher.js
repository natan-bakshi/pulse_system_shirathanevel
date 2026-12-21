// Host-side semantics for the stock NagishLi controls. No changes to vendor files.
(() => {
  function connect() {
    const strip = document.getElementById('NagishLiBarStrip');
    if (!strip) return false;
    const bar = document.getElementById('NagishLiBar');
    const name = window.nl_lang === 'en' ? 'Accessibility menu' : 'תפריט נגישות';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', name);
    strip.setAttribute('aria-label', name);
    const expanded = () => strip.classList.contains('open');
    function sync() {
      // When expanded the strip also contains independent positioning controls.
      strip.setAttribute('role', expanded() ? 'group' : 'button');
      if (expanded()) strip.removeAttribute('aria-expanded');
      else strip.setAttribute('aria-expanded', 'false');
      bar.querySelectorAll('#NagishLiToggleMenus, span[id^="NagishLiMove"][aria-label], #NagishLiStatement, .nl-dropdown-toggle')
        .forEach(control => control.setAttribute('role', 'button'));
    }
    sync();
    new MutationObserver(sync).observe(strip, {attributes:true, attributeFilter:['class']});
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && expanded() && bar.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        strip.click();
        strip.focus({preventScroll:true});
      } else if (event.target === strip && (event.key === ' ' || event.key === 'Enter')) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) strip.click();
      }
    }, true);
    return true;
  }
  if (!connect()) {
    const observer = new MutationObserver(() => { if (connect()) observer.disconnect(); });
    observer.observe(document.body, {childList:true, subtree:true});
    setTimeout(() => observer.disconnect(), 10000);
  }
})();
