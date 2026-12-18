const STORAGE = 'topchef_delivery_registration';
const el = id => document.getElementById(id);
const codeStages = new Set(['unverified', 'verify_old_email', 'verify_new_email']);

function clearCode() {
  document.querySelectorAll('.otp-box').forEach(input => { input.value = ''; });
}

export function connectRegistration({ request, navigate, notify }) {
  let registration;
  try {
    registration = JSON.parse(sessionStorage.getItem(STORAGE));
  } catch {
    sessionStorage.removeItem(STORAGE);
  }

  function remember(value) {
    registration = value;
    if (value) sessionStorage.setItem(STORAGE, JSON.stringify(value));
    else sessionStorage.removeItem(STORAGE);
    el('connectedRegistrationFollow').hidden = !value;
  }

  async function submit(buttonId, path, body, completed) {
    const button = el(buttonId);
    if (button.disabled) return;
    button.disabled = true;
    try {
      const result = await request(`/registration/${path}`, {
        method: 'POST', body, credential: null, timeout: path === 'status' ? 12000 : 35000
      });
      completed(result);
    } catch (error) {
      if (error.status === 410) {
        remember(null);
        notify('انتهت صلاحية الكود. اطلب كود جديد.', 'error');
        navigate('register');
      } else if (error.status === 429) {
        notify('محاولات كتير. استنى شوية واطلب كود جديد.', 'error');
      } else if (error.status === 409) {
        notify(error.detail || 'طلب التسجيل اتغيّر. تابع الطلب أو حاول مرة تانية.', 'error');
      } else if ([400, 401, 422].includes(error.status)) {
        notify(path === 'verify' ? 'كود التأكيد مش صحيح' : 'راجع البيانات المدخلة', 'error');
      } else {
        notify('تعذّر إكمال الطلب. حاول مرة تانية.', 'error');
      }
    } finally {
      button.disabled = false;
    }
  }

  function start() {
    const email = el('regEmail').value.trim();
    const fullName = el('regFullName').value.trim();
    const phone = el('regPhone').value.trim();
    const password = el('regPassword').value;
    const passwordConfirm = el('regPasswordConfirm').value;
    if (!email || !el('regEmail').checkValidity() || fullName.length < 2 ||
        !/^01[0125][0-9]{8}$/.test(phone) || !/^[A-Za-z0-9]{6,72}$/.test(password)) {
      notify('راجع الإيميل والاسم ورقم الموبايل وكلمة المرور', 'error');
      return;
    }
    if (password !== passwordConfirm) {
      notify('كلمتا المرور غير متطابقتين', 'error');
      return;
    }
    return submit('registerSubmitBtn', 'start', { email, full_name: fullName, phone, password }, result => {
      remember({ token: result.request_token, email, status: result.status || 'unverified' });
      el('regPassword').value = '';
      el('regPasswordConfirm').value = '';
      clearCode();
      resume();
      document.querySelector('.otp-box').focus();
    });
  }

  function verify() {
    const code = [...document.querySelectorAll('.otp-box')].map(input => input.value).join('');
    if (!/^[0-9]{6}$/.test(code)) {
      notify('ادخل كود التأكيد المكوّن من ٦ أرقام', 'error');
      return;
    }
    const current = registration;
    if (!current || !codeStages.has(current.status)) return;
    return submit('verifyOtpBtn', 'verify', { request_token: current.token, code }, result => {
      if (registration !== current) return;
      remember({ ...current, status: result.status });
      if (result.status === 'verify_new_email') {
        clearCode();
        notify('تم تأكيد الإيميل القديم. ادخل الكود اللي اتبعت للإيميل الجديد.', 'success');
      }
      resume();
      if (result.status === 'verify_new_email') document.querySelector('.otp-box').focus();
    });
  }

  function status() {
    const current = registration;
    if (!current) return;
    return submit('checkApprovalBtn', 'status', { request_token: current.token }, result => {
      if (registration !== current) return;
      if (current.status !== result.status) clearCode();
      remember({ ...current, status: result.status });
      resume();
    });
  }

  function resume() {
    if (!registration) return;
    if (codeStages.has(registration.status)) {
      el('otpTargetPhone').textContent = registration.status === 'verify_old_email'
        ? 'أدخل الكود المرسل للإيميل القديم'
        : registration.email;
      el('regEmail').value = registration.email;
      navigate('otp');
      return;
    }
    const copy = {
      pending: ['طلبك قيد المراجعة', 'تم تأكيد بريدك وإرسال الطلب للإدارة.'],
      approved: ['تم إنشاء حسابك', 'تقدر تدخل بالإيميل وكلمة المرور اللي اخترتها.'],
      rejected: ['الطلب اترفض', 'تواصل مع إدارة المطعم لو محتاج تعرف تفاصيل القرار.'],
      superseded: ['الطلب ده اتقفل', 'تابع آخر طلب تسجيل أو تواصل مع إدارة المطعم.']
    };
    const [heading, text] = copy[registration.status] || copy.pending;
    el('pendingHeading').textContent = heading;
    el('pendingSubheading').textContent = text;
    el('checkApprovalBtn').style.display = registration.status === 'pending' ? '' : 'none';
    if (registration.status === 'approved') el('loginUsername').value = registration.email;
    navigate('pending');
  }

  function boot() {
    const follow = el('connectedRegistrationFollow');
    follow.hidden = !registration;
    follow.addEventListener('click', () => {
      resume();
      if (registration.status === 'pending' || codeStages.has(registration.status)) status();
    });
    el('registerSubmitBtn').querySelector('span:last-child').textContent = 'إرسال كود التأكيد';
  }

  function allows(target) {
    return target === 'register' || (target === 'otp' && codeStages.has(registration?.status)) ||
      (target === 'pending' && registration && !codeStages.has(registration.status));
  }

  return { boot, start, verify, status, allows };
}
