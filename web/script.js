const header = document.querySelector('.site-header');
const menuButton = document.querySelector('.menu-button');
const nav = document.querySelector('.site-nav');
const logoImages = document.querySelectorAll('.brand-logo');
const year = document.querySelector('#year');

logoImages.forEach((img) => {
  img.addEventListener('error', () => {
    img.style.display = 'none';
    const fallback = img.nextElementSibling;
    if (fallback) fallback.style.display = 'inline-flex';
  });
});

const setHeader = () => header?.classList.toggle('scrolled', window.scrollY > 20);
setHeader();
window.addEventListener('scroll', setHeader, { passive: true });

if (menuButton && nav) {
  menuButton.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    menuButton.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('menu-open', open);
  });
  nav.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      nav.classList.remove('open');
      menuButton.setAttribute('aria-expanded', 'false');
      document.body.classList.remove('menu-open');
    });
  });
}

const observer = new IntersectionObserver((entries) => {
  entries.forEach((entry) => {
    if (entry.isIntersecting) {
      entry.target.classList.add('visible');
      observer.unobserve(entry.target);
    }
  });
}, { threshold: 0.13 });

document.querySelectorAll('.reveal').forEach((el) => observer.observe(el));

const profileData = {
  urban: { smoothness: 84, acceleration: 61, braking: 48, lateral: 78, confidence: 88, samples: 426, status: 'High coverage' },
  highway: { smoothness: 91, acceleration: 54, braking: 39, lateral: 88, confidence: 72, samples: 233, status: 'Medium coverage' },
  rain: { smoothness: 79, acceleration: 42, braking: 44, lateral: 82, confidence: 31, samples: 64, status: 'Learning' },
};

const updateProfile = (context) => {
  const data = profileData[context];
  if (!data) return;
  ['smoothness', 'acceleration', 'braking', 'lateral'].forEach((key) => {
    const label = document.querySelector(`[data-metric="${key}"]`);
    const bar = document.querySelector(`[data-bar="${key}"]`);
    if (label) label.textContent = `${data[key]}%`;
    if (bar) bar.style.setProperty('--value', `${data[key]}%`);
  });
  const confidence = document.querySelector('[data-confidence]');
  const samples = document.querySelector('[data-samples]');
  const status = document.querySelector('[data-status]');
  if (confidence) confidence.textContent = `${data.confidence}%`;
  if (samples) samples.textContent = String(data.samples);
  if (status) status.textContent = data.status;
};

document.querySelectorAll('.context-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.context-tab').forEach((item) => {
      const active = item === tab;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', String(active));
    });
    updateProfile(tab.dataset.context);
  });
});

if (year) year.textContent = String(new Date().getFullYear());
