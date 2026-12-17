# 🍗 مطعم توب شيف | تطبيق كابتن الدليفري

### واجهة تطبيق الكابتن لإدارة رحلات التوصيل واستلام الكاش وتأكيد التسليم.

هذا المستودع يحتوي على واجهة تطبيق الدليفري. تصميم المنيو الاقتراحي نُقل إلى المستودع الشقيق `menu` داخل `delivery-menu-proposal/`، ومصدر منيو الزبائن موجود في جذر مستودع `menu`.

### تشغيل باك إند الدليفري محليًا

من جذر مستودع `delivery`، استخدم Python 3.12:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
.\.venv\Scripts\python.exe -m backend add-captain captain1 --name "Test Captain" --branch "Demo" --vehicle "Scooter"
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

أمر إنشاء الكابتن بيطلب كلمة المرور تفاعليًا. قاعدة البيانات المحلية تتخزن افتراضيًا في `backend/data/delivery.sqlite3`، ويمكن تحديد مسار مختلف عبر `DELIVERY_DB`. وثائق الـAPI التفاعلية في [Swagger](http://127.0.0.1:8000/docs).

لتجربة الإسناد محليًا، احفظ مثال البيانات التالي باسم `assignment.json`، ثم نفّذ `python -m backend load-assignment captain1 assignment.json` باستخدام نفس البيئة. أعد التحميل بقيمة `"ready": true` لمحاكاة تأكيد الكاشير للجاهزية.

```json
{
  "order_id": "demo-1428",
  "customer_name": "Demo Customer",
  "customer_phone": "00000000000",
  "customer_address": "Demo Address",
  "items": [{"name": "Demo Meal", "quantity": 1}],
  "payment_method": "cash",
  "amount_due_piastres": 35000,
  "delivery_fee_piastres": 3000,
  "restaurant_due_piastres": 32000,
  "ready": false
}
```

سجّل الدخول عبر `POST /api/v1/auth/login`، واستخدم التوكن في Swagger عبر زر **Authorize**. تقدر تقرأ الطلبات من `GET /api/v1/orders`، وتؤكد الاستلام عبر `POST /api/v1/orders/{order_id}/pickup`، ثم التسليم عبر `POST /api/v1/orders/{order_id}/deliver`. للأوردر النقدي ابعت `{"cash_collected": true}` مع تأكيد التسليم. كل المبالغ بالقروش، وملخص الماليات بيجمع التسليمات المحلية فقط.

لتشغيل اختبارات الـAPI، ثبّت `backend/requirements-dev.txt` وشغّل `python -m pytest backend/tests` من جذر المستودع.

لو الكابتن استلم الأوردر وتعذّر تسليمه، يقدر يسجّل السبب عبر `POST /api/v1/orders/{order_id}/fail` بجسم مثل `{"reason": "العميل لا يرد"}`. الأوردر ينتقل للسجل المحلي، ويمكن عرضه من `GET /api/v1/orders?view=history&outcome=failed`. المحاولة المتعذّرة لا تسجّل تحصيلًا ولا أتعابًا.

---

### ربط السيستم الرئيسي

طبّق migration `d1214deliveryready` على قاعدة بيانات البيئة المستهدفة في السيستم الرئيسي قبل تشغيل الكود الجديد. لتجربة الربط محليًا، اضبط `DELIVERY_RESTAURANT_URL` على عنوان السيستم الرئيسي قبل تشغيل باك إند الدليفري على بورت منفصل:

```powershell
$env:DELIVERY_RESTAURANT_URL = "http://127.0.0.1:8000"
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8001
```

في الوضع ده، باك إند الدليفري يستخدم حساب الكابتن من السيستم الرئيسي. الطلب يظهر للكابتن من لحظة الإسناد أو إعادة الإسناد بحالة «في انتظار الجاهزية». بعد تأكيد الطلب، الكاشير يضغط «جاهز للاستلام» فيظهر زر الاستلام للكابتن. الكابتن يسجّل الاستلام والتسليم، والرئيسي يحفظ حالة الطلب وتحويل مستحقات المطعم لعهدة الكابتن عند التحصيل النقدي. حالة الإسناد تعتمد على حقل توافر الكابتن في السيستم الرئيسي من migration `d1217deliveryavail`. تسجيل الخروج يغيّر الحالة إلى «غير متصل».

شغّل الواجهة بـ`npm ci` ثم `npm run dev`. الواجهة ترسل الطلبات إلى `/api/v1`، وVite يمررها لباك إند الدليفري على بورت 8001. الواجهة تحدّث قائمة الطلبات كل 20 ثانية والشاشة ظاهرة. للتشغيل من نفس الباك إند بعد البناء بـ`npm run build`، اضبط `DELIVERY_WEB_DIR=dist` قبل تشغيل Uvicorn. وضع العرض التجريبي متاح بتعيين `VITE_DELIVERY_DEMO=true` قبل بناء أو تشغيل Vite.

الكابتن يقدر يسجّل بالإيميل من الواجهة. السيستم الرئيسي يرسل كود صالح لـ١٠ دقايق، وبعد التأكيد يظهر الطلب في **الدليفري ← طلبات تسجيل الكباتن** عند الأدمن. بعد الموافقة يدخل الكابتن بالإيميل وكلمة المرور. تشغيل التسجيل يحتاج migration `d1216deliveryreg` وRedis وخدمة البريد مفعّلة في السيستم الرئيسي. الخريطة متروكة لمرحلة لاحقة.

في الوضع المتصل، الكابتن يسجّل سبب التعذّر بعد استلام الأوردر. البلاغ يظهر في خانة **الدليفري** عند الكاشير وفي سجل الطلبات المتعذّرة عند الكابتن. بعد استلام الأوردر فعليًا، الكاشير يؤكّد الرجوع ويقدر يعيد الإسناد كمحاولة جديدة أو يطلب الإلغاء للمراجعة. المسار يحتاج migration `d1218deliveryreturn` في السيستم الرئيسي.

الكابتن يرسل طلب توريد من **العهدة والماليات**، والكاشير يراجعه في **تشغيل الدليفري ← طلبات توريد الكباتن**. الطلب المعلّق أو الراجع للتعديل لا يخصم من العهدة. التأكيد في شيفت مفتوح يوزّع الكاش على أقدم الطلبات المسلّمة بالترتيب، ويسجّل الجزء المتبقي في عهدة الكابتن. ربط التوريد يحتاج migration `d1218riderremit`.

### 🌐 المعاينة المنشورة
- **تطبيق الدليفري:** [اضغط هنا للمعاينة](https://abdullatifmahmoude.github.io/topchef-delivery-menu/)
- **منيو المطعم:** [اضغط هنا للمعاينة](https://abdullatifmahmoude.github.io/topchef-delivery-menu/menu/)

---
Developed for **Top Chef Restaurant** by **Abdullatif Mahmoud**.
