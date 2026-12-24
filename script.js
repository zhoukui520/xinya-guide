(function () {
  const tabs = Array.from(document.querySelectorAll('.tab'));
  const panels = Array.from(document.querySelectorAll('.stage-panel'));

  function activate(id) {
    tabs.forEach((t) => {
      const on = t.dataset.stage === id;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    panels.forEach((p) => p.classList.toggle('is-active', p.id === id));
  }

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => activate(tab.dataset.stage));
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const i = tabs.indexOf(tab);
      const next = e.key === 'ArrowRight' ? (i + 1) % tabs.length : (i - 1 + tabs.length) % tabs.length;
      tabs[next].focus();
      activate(tabs[next].dataset.stage);
    });
  });

  // 导航滚动高亮
  const navLinks = Array.from(document.querySelectorAll('.nav a[href^="#"]'));
  const navSections = navLinks
    .map((a) => document.querySelector(a.getAttribute('href')))
    .filter(Boolean);

  function updateNavHighlight() {
    if (!navSections.length) return;
    const line = window.scrollY + 140;
    let currentId = navSections[0].id;
    navSections.forEach((sec) => {
      if (sec.offsetTop <= line) currentId = sec.id;
    });
    // 滚动到底部时，强制高亮最后一个板块
    if (window.innerHeight + window.scrollY >= document.body.scrollHeight - 4) {
      currentId = navSections[navSections.length - 1].id;
    }
    navLinks.forEach((a) => {
      a.classList.toggle('is-active', a.getAttribute('href') === '#' + currentId);
    });
  }

  window.addEventListener('scroll', updateNavHighlight, { passive: true });
  window.addEventListener('resize', updateNavHighlight);
  updateNavHighlight();

  // 滚动淡入
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.style.opacity = '1';
          entry.target.style.transform = 'translateY(0)';
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12 }
  );

  document.querySelectorAll('.card, .tip, .notice').forEach((el) => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(22px)';
    el.style.transition = 'opacity .6s ease, transform .6s ease';
    observer.observe(el);
  });
})();
