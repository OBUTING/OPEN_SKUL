document.addEventListener('DOMContentLoaded', () => {
  const burger = document.querySelector('.hamburger');
  const links = document.querySelector('.navlinks');
  if (burger && links) {
    burger.addEventListener('click', () => links.classList.toggle('open'));
    links.querySelectorAll('a').forEach(a => a.addEventListener('click', () => links.classList.remove('open')));
  }

  // Show only the clicked section (Home/About/Academics/etc.) instead of one long scrolling
  // page. Delegated so it covers the main nav, the "Apply Now" button, and footer links alike —
  // anything linking to a #id that matches one of the page-section blocks.
  const pageSections = document.querySelectorAll('.page-section');
  if (pageSections.length) {
    document.addEventListener('click', (e) => {
      const link = e.target.closest('a[href^="#"]');
      if (!link) return;
      const id = link.getAttribute('href').slice(1);
      const target = document.getElementById(id);
      if (!target || !target.classList.contains('page-section')) return;
      e.preventDefault();
      pageSections.forEach(s => s.classList.remove('active-page'));
      target.classList.add('active-page');
      document.querySelectorAll('.navlinks a').forEach(a => a.classList.remove('active-nav'));
      document.querySelectorAll(`.navlinks a[href="#${id}"]`).forEach(a => a.classList.add('active-nav'));
      window.scrollTo({ top: 0, behavior: 'instant' });
      links?.classList.remove('open');
    });
  }

  // Contact form (public site) — posts to the real backend
  const contactForm = document.querySelector('#contact-form');
  if (contactForm) {
    contactForm.addEventListener('submit', async e => {
      e.preventDefault();
      const status = document.querySelector('#contact-status');
      const btn = contactForm.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const data = await apiRequest('/public/contact', { method: 'POST', body: {
          name: document.querySelector('#c-name').value.trim(),
          email: document.querySelector('#c-email').value.trim(),
          message: document.querySelector('#c-msg').value.trim(),
        }});
        status.textContent = data.message;
        status.style.display = 'block';
        contactForm.reset();
      } catch (err) {
        status.textContent = formatApiError(err);
        status.style.display = 'block';
      } finally {
        btn.disabled = false;
      }
    });
  }

  // Live News & Events from the backend, falling back to the static cards below if it's unavailable
  const newsGrid = document.querySelector('#news-grid');
  if (newsGrid) {
    fetch('/api/public/announcements').then(r => r.json()).then(data => {
      if (!data.announcements || !data.announcements.length) return; // keep static fallback content
      const esc = s => { const d = document.createElement('div'); d.textContent = s ?? ''; return d.innerHTML; };
      newsGrid.innerHTML = data.announcements.slice(0, 6).map(a => `
        <div class="card">
          <span class="tag">${esc(a.type)}</span>
          <h3>${esc(a.title)}</h3>
          <p>${esc(a.body)}</p>
          ${a.event_date ? `<p style="font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);">${new Date(a.event_date).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'})}${a.venue ? ' · ' + esc(a.venue) : ''}</p>` : ''}
        </div>`).join('');
    }).catch(() => { /* keep static fallback content */ });
  }

  // Admissions enquiry form (public site) — posts to the real backend
  const admissionForm = document.querySelector('#admission-form');
  if (admissionForm) {
    admissionForm.addEventListener('submit', async e => {
      e.preventDefault();
      const form = e.target;
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      btn.textContent = 'Submitting…';
      try {
        const data = await apiRequest('/public/admissions', { method: 'POST', body: {
          guardianName: document.querySelector('#a-name').value.trim(),
          childName: document.querySelector('#a-child').value.trim(),
          gradeApplied: document.querySelector('#a-grade').value,
          phone: document.querySelector('#a-phone').value.trim(),
        }});
        alert(data.message);
        form.reset();
      } catch (err) {
        alert(formatApiError(err));
      } finally {
        btn.disabled = false;
        btn.textContent = 'Submit Enquiry';
      }
    });
  }
});
