<div dir="rtl">

# دليل ربط كود الـ State Machine بدريفرات الـ MCU

الدليل ده بيشرح إزاي تاخد الكود اللي ADIA بيولّده من الـ State Machine وتربطه بدريفراتك انت، من غير HIL module. المثال المستخدم هو `samples/stateflow/fixed-point.adia` (تحكم في سخان: حرارة داخلة و duty خارج)، ونفس الخطوات لأي مخطط.

لو عايز نفس الدليل بأسماء المخطط بتاعك (الحالات والبيانات والأحداث وكود مثال جاهز)، شغّل أمر التحقق في آخر الصفحة: هيكتبلك ملف `INTEGRATION_GUIDE.md`.

## 1. الخطوات باختصار

1. في ADIA: افتح المخطط، اعمل Validate، وبعدين Generate C/H.
2. ضيف محتوى فولدر `production` بس لمشروع الـ IDE بتاعك.
3. اكتب ملف واحد من عندك، مثلًا `app_sm.c`، يوصّل الدريفرات بالمخطط (جاهز في القسم 4).
4. نادي `App_Init` مرة واحدة بعد تهيئة الـ clock والدريفرات.
5. نادي `App_Tick` كل tick (الرقم في `SM_TICK_MS`، وهنا 10 ms).
6. جرّب من غير حمل حقيقي الأول، وتأكد إن المخارج الآمنة بتشتغل لما الـ tick يتأخر.

## 2. الملفات

### `production`: ده اللي بيتحط على الـ MCU

| الملف | يتعمله compile | وظيفته |
| --- | --- | --- |
| `sm_config.h` | | الـ tick، أرقام الحالات، أنواع الأخطاء `SM_Error_t`، الأحداث `SM_Event_t`، وبيانات المخطط `SM_Data_t` |
| `sm_core.h` | | الدوال اللي بتناديها. ده الـ header الوحيد اللي تطبيقك محتاجه |
| `sm_core.c` | نعم | المحرك: ترتيب الـ transitions، عدادات الوقت، الدخول والخروج من الحالات، والتصرف عند الخطأ |
| `sm_user_logic.c` / `.h` | نعم | كود الـ entry / during / exit وكود الـ transitions والدوال اللي انت كاتبها في المخطط |
| `sm_mapping.c` / `.h` | نعم | جداول ثابتة للحالات والقنوات، و`SM_Init` بتراجعها |
| `sm_safety.c` / `.h` | نعم | مراجعة سلامة الحالات قبل كل خطوة، والمخارج الآمنة |
| `mcal_dio.h` | | أسماء دوال الدريفرات في حالة استخدام HIL mapping بس (القسم 6) |
| `sm_xbridges.c` / `.h` | نعم | بيظهر بس لو فيه بلوكات X-Bridges جوه الحالات |

ما تعدّلش في الملفات دي بإيدك: أي Generate جديد هيمسح التعديل. عدّل في المخطط، أو في `app_sm.c` بتاعك.

ملفات الـ `production` ممكن تلاقيها مكررة في أول فولدر التصدير. ضيف نسخة واحدة بس، وإلا الـ linker هيشتكي من تكرار الدوال.

### `tests` و `verification`: للكمبيوتر بس

| الملف | وظيفته |
| --- | --- |
| `tests/` | اختبارات وحدة جاهزة بتتشغل على الكمبيوتر بـ gcc |
| `verification/sm_testing_report.md` | نتيجة الاختبارات |
| `verification/traceability_matrix.csv` | كل حالة و transition مربوطة بسطور الكود والاختبارات |
| `verification/misra_compliance_report.md` | حالة قواعد MISRA |
| `verification/certification_workproducts.md` | ملخص المستندات اللي المراجع بيطلبها |
| `verification/static_metrics_report.md` | حجم وتعقيد الدوال |

## 3. الدوال

### دوال بتناديها انت

| الدالة | تناديها إمتى | بتعمل إيه |
| --- | --- | --- |
| `SM_Init(&sm)` | مرة واحدة في الأول | تراجع الجداول، تحط القيم الابتدائية، وتدخل الحالات الابتدائية |
| `SM_Step(&sm, elapsed_ms)` | كل tick | خطوة واحدة للمخطط: تزود الوقت، تراجع الـ transitions، وتنفذ الأكشنز |
| `SM_Dispatch(&sm, event)` | لما يحصل حدث | خطوة بالحدث ده من غير ما تزود الوقت. موجودة بس لو المخطط فيه أحداث |
| `SM_Reset(&sm)` | عشان تخرج من خطأ | تمسح الخطأ وترجّع المخطط للبداية |
| `SM_GetError(&sm)` | أي وقت | الخطأ المسجل، أو `SM_ERR_NONE` |
| `SM_IsStateActive(&sm, SM_ST_HEATING)` | أي وقت | هل الحالة دي شغالة؟ |
| `SM_GetActive(&sm, 0U)` | أي وقت | الحالة الشغالة في المستوى الأول |
| `SM_ReadInputs` / `SM_WriteOutputs` / `SM_Sync_IO` | مع HIL mapping بس | قراءة وكتابة القنوات. من غير mapping مش بتنقل أي بيانات |

### دوال الكود المولّد بيناديها، مش انت

| الاسم | معناه |
| --- | --- |
| `SM_ST_<الحالة>_Entry` | كود الدخول للحالة |
| `SM_ST_<الحالة>_During` | كود الحالة وهي شغالة |
| `SM_ST_<الحالة>_Exit` | كود الخروج منها |
| `SM_ST_<الحالة>_On_1` | كود الحالة عند حدث معين |
| `SM_CA_...` | condition action على transition |
| `SM_Fn_...` | دالة أو truth table من المخطط |
| `SM_Send_<الحالة>_<الحدث>` | المخطط بيبعت حدث لحالة جواه |
| `SM_Test_...` | للاختبار على الكمبيوتر بس، ومش موجودة في الـ firmware |

## 4. كود الربط

المثال ده هو الناتج الفعلي لمخطط السخان، ومتجرّب: بيترجم من غير تحذيرات وبيشتغل. دوال `BSP_...` هي دريفراتك، وسمّيها زي ما تحب.

</div>

```c
#include "sm_core.h"

/* Your drivers. */
extern int16_t BSP_Read_temp(void);
extern void BSP_Write_duty(uint8_t value);
extern void BSP_SafeOutputs(void);
extern void BSP_KickWatchdog(void);

void App_Init(void);
void App_Tick(uint32_t elapsed_ms);

static ADIA_Instance_t sm;

void App_Init(void)
{
    if (SM_Init(&sm) != SM_ERR_NONE) {
        BSP_SafeOutputs();
    }
}

/* Every 10 ms; elapsed_ms is measured, SM_TICK_MIN_MS .. SM_TICK_MAX_MS. */
void App_Tick(uint32_t elapsed_ms)
{
    sm.data.temp = BSP_Read_temp();
    if (SM_Step(&sm, elapsed_ms) == SM_ERR_NONE) {
        BSP_Write_duty(sm.data.duty);
        BSP_KickWatchdog();
    } else {
        /* Latched until SM_Reset(&sm). */
        BSP_SafeOutputs();
    }
}
```

<div dir="rtl">

مثال للدريفرات على STM32 HAL. الدوال والأسماء دي مثال تعدّله حسب البورد بتاعك (`hadc1` و `htim3` و `hiwdg` من CubeMX):

</div>

```c
#include "main.h"

extern ADC_HandleTypeDef hadc1;
extern TIM_HandleTypeDef htim3;
extern IWDG_HandleTypeDef hiwdg;

/* LM35: 10 mV per degree, 12 bit, 3.3 V. The chart holds degrees x 256. */
int16_t BSP_Read_temp(void)
{
    /* No reading: far below the declared range, so that the chart stops with SM_ERR_RANGE. */
    int16_t value = INT16_MIN;
    (void)HAL_ADC_Start(&hadc1);
    if (HAL_ADC_PollForConversion(&hadc1, 1U) == HAL_OK) {
        uint32_t scaled = (HAL_ADC_GetValue(&hadc1) * 330U * 256U) / 4095U;
        value = (scaled > (uint32_t)INT16_MAX) ? INT16_MAX : (int16_t)scaled;
    }
    return value;
}

/* The chart holds percent x 2: 0 .. 200. */
void BSP_Write_duty(uint8_t value)
{
    uint32_t period = __HAL_TIM_GET_AUTORELOAD(&htim3) + 1U;
    __HAL_TIM_SET_COMPARE(&htim3, TIM_CHANNEL_1, (period * value) / 200U);
}

void BSP_SafeOutputs(void)
{
    __HAL_TIM_SET_COMPARE(&htim3, TIM_CHANNEL_1, 0U);
}

void BSP_KickWatchdog(void)
{
    (void)HAL_IWDG_Refresh(&hiwdg);
}
```

<div dir="rtl">

لو قراءة الـ ADC فشلت، المثال بيرجّع قيمة بره مدى `temp` المكتوب في المخطط (0 لـ 100)، فالمخطط يوقف بـ `SM_ERR_RANGE` والمخارج تتقفل. ما ترجّعش صفر: المخطط هيفهمه «برد» ويزوّد السخان. الحماية دي محتاجة مدى مكتوب للمدخل في المخطط.

المناداة من الـ main loop:

</div>

```c
App_Init();
uint32_t last = HAL_GetTick();
for (;;) {
    uint32_t now = HAL_GetTick();
    if ((now - last) >= SM_TICK_MS) {
        App_Tick(now - last);
        last = now;
    }
}
```

<div dir="rtl">

مع FreeRTOS: task واحدة فيها `vTaskDelayUntil` بـ 10 ms، وتقيس الوقت وتنادي `App_Tick`.

## 5. حاجات لازم تاخد بالك منها

**الوقت.** `elapsed_ms` لازم يكون بين `SM_TICK_MIN_MS` و `SM_TICK_MAX_MS` (هنا 9 لـ 11). بره المدى ده المخطط بيوقف بـ `SM_ERR_TIMING`. مدة أي دريفر بطيء بتدخل في الحساب.

**الأخطاء.** بعد أول خطأ المخطط بيقف، و`SM_Step` بترجّع نفس الخطأ لحد `SM_Reset`. قفل المخارج مسؤوليتك في `BSP_SafeOutputs`. اعمل `SM_Reset` بقرار واضح، مش أوتوماتيك في كل مرة.

| الخطأ | السبب |
| --- | --- |
| `SM_ERR_TIMING` | الـ tick اتأخر أو بدري |
| `SM_ERR_CONFIGURATION` | الجداول الثابتة فيها مشكلة |
| `SM_ERR_SAFETY_VIOLATION` | الحالات مش متسقة، غالبًا الذاكرة اتكتب عليها |
| `SM_ERR_ARITHMETIC` | قسمة على صفر أو ناتج مش رقم |
| `SM_ERR_RANGE` | مدخل بره المدى المكتوب في المخطط |
| `SM_ERR_INDEX` | رقم عنصر بره حدود الـ array |
| `SM_ERR_FLOW_LIMIT` | loop في المخطط ماخلصتش |
| `SM_ERR_INVALID_ARGUMENT` | قيمة غلط، زي حدث مش معروف |
| `SM_ERR_XBRIDGES_NUMERIC` | خطأ رقمي في بلوك X-Bridges |
| `SM_ERR_NULL_INSTANCE` | الدالة اتنادت بمؤشر فاضي |

**الـ interrupts.** الكود مفيهوش قفل. ما تناديش `SM_Step` أو `SM_Dispatch` من interrupt. خزّن الحدث هناك، ونادي `SM_Dispatch` من نفس الـ task بتاعة `App_Tick`.

**الـ fixed point.** المتغير بيتخزن مضروب في 2 أس عدد بتات الكسر، ومكتوب جنبه في `sm_config.h`. مثلًا `fixdt(1,16,8)` يعني القيمة × 256، فـ 20.5 درجة بتتخزن 5248.

**أكتر من نسخة.** لو عندك سخانين، اعمل `ADIA_Instance_t` لكل واحد. مفيش بيانات مشتركة بينهم.

**إعدادات الـ compiler.**

- معيار C11 (أو اللي مختاره في إعدادات المخطط).
- ما تعرّفش `ADIA_TESTING` ولا `SM_TRACE_ENABLED` في الـ firmware.
- ما تستخدمش `-ffast-math`، وعلى Cortex-M4F/M7 ضيف `-ffp-contract=off`.
- ضيف `-lm` لو المخطط بيستخدم دوال رياضية.

## 6. دوال `MCAL_...`: تلزمك إمتى؟

من غير HIL mapping ومع إيقاف Safety mode، الكود مش بينادي أي دالة منها ومش محتاج تكتبها.

| الحالة | المطلوب منك |
| --- | --- |
| Safety mode شغال | تكتب `MCAL_ApplySafeOutputs` |
| فيه HIL mapping | تكتب الدوال اللي المخطط بيناديها: `MCAL_Dio_ReadChannel`، `MCAL_Dio_WriteChannel`، `MCAL_ReadChannelValue`، `MCAL_WriteChannelValue`، `MCAL_ApplySafeOutputs`، `MCAL_Watchdog_Kick` |

لو الـ linker قال `undefined reference to MCAL_...`، يبقى المخطط محتاج الدالة دي: اكتبها عندك بنفس الشكل الموجود في `mcal_dio.h`. ملف `INTEGRATION_GUIDE.md` بيقولك بالاسم أنهي منها مطلوب.

## 7. التحقق قبل ما تحمّل على البورد

من فولدر ADIA:

</div>

```bash
npm run verify:sm:codegen -- --model my_project.adia --output verify_out
```

<div dir="rtl">

الأمر بيشغّل الاختبارات والتغطية والـ sanitizers و clang-tidy و MISRA، ويكتب `verify_out/INTEGRATION_GUIDE.md`. محتاج `gcc` و `clang-tidy` و `cppcheck` على الجهاز.

| الاختيار | فايدته |
| --- | --- |
| `--target stm32f103c8t6` | يترجم الكود للـ MCU كمان. من غيره النتيجة النهائية بتفضل REJECTED لأن خطوة الـ target ناقصة. `--help` بيعرض الأنواع |
| `--mcdc` | يطلب تغطية MC/DC كاملة (clang 18 أو أحدث) |
| `--write-justifications gaps.json` | يكتب الكود اللي مفيش اختبار وصله، عشان تراجعه |
| `--justifications gaps.json` | يقبل الأسباب بعد ما تكتبها مع اسم المراجع. الملف بيتلغي لو المخطط اتغير |

لخطوة الـ target لازم إصدار المترجم يطابق اللي ADIA مثبّته لنوع الـ MCU (`arm-none-eabi-gcc 10.3.1` لـ STM32). إصدار تاني بيترفض.

**النجاح هنا مش شهادة.** ده دليل بيتقدم للمراجع. الاختبار على البورد نفسه، ومراجعة المتطلبات، واعتماد الأدوات بيفضلوا مطلوبين.

## 8. قائمة مراجعة على البورد

- [ ] المشروع بيترجم من غير تحذيرات، وفولدر `production` متضاف مرة واحدة.
- [ ] الـ tick متقاس على pin بالأوسيلوسكوب.
- [ ] كل مدخل ومخرج متجرّب لوحده، بالوحدة والـ scaling الصح.
- [ ] تأخير الـ tick عن قصد بيشغّل المخارج الآمنة.
- [ ] الـ watchdog بيعمل reset لو الـ loop وقف.
- [ ] مدخل بره المدى بيوقف المخطط.
- [ ] الـ stack فيه مساحة كفاية بعد أطول سيناريو.

</div>
