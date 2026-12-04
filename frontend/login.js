document.querySelector('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.querySelector('#login-btn');
  const errorEl = document.querySelector('#login-error');
  errorEl.style.display = 'none';
  btn.disabled = true;
  btn.textContent = 'Logging in…';

  try {
    await apiRequest('/auth/login', {
      method: 'POST',
      body: { email: document.querySelector('#l-user').value.trim(), password: document.querySelector('#l-pass').value },
    });
    window.location.href = 'dashboard.html';
  } catch (err) {
    errorEl.textContent = err.status === 423 ? err.message : (formatApiError(err) || 'Login failed. Please try again.');
    errorEl.style.display = 'block';
    btn.disabled = false;
    btn.textContent = 'Log In';
  }
});
