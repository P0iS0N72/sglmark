"""Правила документа «Вывод из оборота» (LK_RECEIPT) — единственный источник.

По «Описанию True API ГИС МТ» v775.0 (23.12.2026): параметры LK_RECEIPT, справочники
«Причины выбытия» и «Проверка места осуществления деятельности».

Сервер берёт отсюда причины и их доступность (app/routers/shop_reports.py),
интерфейс — те же данные: при сборке статики tools/build_static.py кладёт
RULES в бандл как глобальную WD_RULES перед static/js/withdraw-rules.js.
Модуль без зависимостей — его импортирует и сборщик статики.
"""
from __future__ import annotations

# Причины выбытия: код → название, по группам для выпадающих списков.
ACTION_GROUPS = [
    ("Продажа", [
        ("RETAIL", "Розничная продажа"),
        ("DISTANCE", "Дистанционная продажа"),
        ("BY_SAMPLES", "Продажа по образцам"),
        ("VENDING", "Продажа через вендинговый аппарат"),
        ("EAS_TRADE", "Трансграничная продажа в страны ЕАЭС"),
        ("BEYOND_EEC_EXPORT", "Экспорт за пределы стран ЕАЭС"),
        ("STATE_CONTRACT", "Продажа по государственному (муниципальному) контракту"),
        ("STATE_SECRET", "Продажа по сделке с государственной тайной"),
    ]),
    ("Фасовка и использование", [
        ("PACKING", "Фасовка"),
        ("OWN_USE", "Использование для собственных нужд"),
        ("PRODUCTION_USE", "Использование для производственных целей"),
        ("MEDICAL_USE", "Использование для медицинского применения"),
        ("VETERINARY_USE", "Использование для ветеринарного применения"),
        ("CAR_SERVICE_USE", "Использование при техобслуживании или ремонте"),
        ("FOOD_SERVICE", "Использование для общественного питания"),
        ("DONATION", "Безвозмездная передача"),
    ]),
    ("Списание", [
        ("EXPIRATION", "Истечение срока годности"),
        ("DESTRUCTION", "Уничтожение"),
        ("UTILIZATION", "Утилизация"),
        ("LOSS", "Утрата"),
        ("RECALL", "Отзыв с рынка"),
        ("CONFISCATION", "Конфискация"),
    ]),
    ("Прочее", [
        ("RETURN", "Возврат физическому лицу"),
        ("MISMATCH", "Пересортица по кодам идентификации"),
        ("OTHER", "Другое"),
    ]),
]
ACTIONS = {code: name for _g, items in ACTION_GROUPS for code, name in items}
# Короткие подписи — для узких колонок истории вывода из оборота.
ACTIONS_SHORT = {
    "RETAIL": "Розничная продажа", "OWN_USE": "Собств. нужды", "PRODUCTION_USE": "Произв. цели",
    "DONATION": "Безвозм. передача", "LOSS": "Утрата", "DESTRUCTION": "Уничтожение",
    "UTILIZATION": "Утилизация", "EXPIRATION": "Истёк срок годности", "RECALL": "Отзыв с рынка",
    "RETURN": "Возврат физлицу", "MISMATCH": "Пересортица", "CONFISCATION": "Конфискация",
    "MEDICAL_USE": "Медиц. применение", "VETERINARY_USE": "Ветеринар. применение",
    "BEYOND_EEC_EXPORT": "Экспорт за пределы ЕАЭС", "EAS_TRADE": "Продажа в страны ЕАЭС",
    "BY_SAMPLES": "Продажа по образцам", "DISTANCE": "Дистанц. продажа", "VENDING": "Вендинговый аппарат",
    "PACKING": "Фасовка", "CAR_SERVICE_USE": "Техобслуживание/ремонт", "FOOD_SERVICE": "Общепит", "STATE_CONTRACT": "Гос. контракт",
    "STATE_SECRET": "Гос. тайна", "OTHER": "Другое",
}

# Доступность причины по товарной группе: only — только эти группы,
# except — все, кроме этих. Нет в списке — для всех групп.
AVAIL = {
    # True API v762.0: для «Мясных изделий» и «Полуфабрикатов» открыты BY_SAMPLES и DISTANCE;
    # для «Соковой продукции» DISTANCE также разрешена (справочник «Причины выбытия», v767.0).
    "BY_SAMPLES": {"except": ["alcohol", "otp", "cableraw", "ncp", "beer", "pyrotechnics", "polymer", "industrial", "nicotindev", "sweets", "softdrinks", "tobacco", "titan", "homeware", "fertilizers"]},
    "DISTANCE": {"except": ["alcohol", "otp", "cableraw", "ncp", "beer", "pyrotechnics", "polymer", "industrial", "nicotindev", "sweets", "tobacco", "titan", "homeware", "fertilizers"]},
    "CAR_SERVICE_USE": {"only": ["autofluids"]},
    "CONFISCATION": {"except": ["softdrinks"]},
    "DESTRUCTION": {"except": ["softdrinks"]},
    "LOSS": {"except": ["softdrinks"]},
    "DONATION": {"except": ["otp", "ncp", "tobacco"]},
    "EXPIRATION": {"only": ["antiseptic", "grocery", "nabeer", "vetpharma", "toys", "conserve", "petfood", "chemistry", "wheelchairs", "milk", "seafood", "autofluids", "beer", "vegetableoil", "softdrinks", "bio", "fire", "construction", "water"]},
    # True API v772.0: новая причина «Использование для общественного питания».
    "FOOD_SERVICE": {"only": ["lp"]},
    "MEDICAL_USE": {"only": ["wheelchairs"]},
    "MISMATCH": {"only": ["beer"]},
    "PACKING": {"only": ["grocery", "petfood", "chemistry", "milk", "meat", "frozen", "radio", "vegetableoil", "sweets", "softdrinks"]},
    "PRODUCTION_USE": {"except": ["antiseptic", "otp", "perfumery", "ncp", "bio", "tobacco", "electronics", "tires"]},
    "RECALL": {"only": ["otp", "toys", "ncp", "heater", "books", "fire", "construction", "tobacco", "titan"]},
    "RETAIL": {"except": ["titan"]},
    "RETURN": {"only": ["bicycle", "perfumery", "toys", "chemistry", "lp", "shoes", "furslp", "electronics", "tires"]},
    "STATE_CONTRACT": {"except": ["grocery"]},
    # True API v773.0: из исключений STATE_SECRET убран nicotindev.
    "STATE_SECRET": {"except": ["alcohol", "nabeer", "cableraw", "beer", "pyrotechnics", "polymer", "industrial", "sweets", "furslp", "titan", "homeware", "fertilizers"]},
    "UTILIZATION": {"except": ["softdrinks", "furslp"]},
    # True API v766.0: «Бакалейная продукция» (grocery) добавлена в VENDING.
    "VENDING": {"only": ["carparts", "antiseptic", "grocery", "nabeer", "vetpharma", "perfumery", "toys", "conserve", "petfood", "chemistry", "wheelchairs", "milk", "seafood", "autofluids", "meat", "frozen", "vegetableoil", "softdrinks", "bio", "water", "electronics"]},
    "VETERINARY_USE": {"only": ["vetpharma"]},
}

# Чем заменить причину, недоступную для товарной группы. Например, мясные
# изделия по справочнику нельзя вывести с «Истечением срока годности» — для
# просроченного товара ГИС МТ принимает «Уничтожение» или «Утилизацию».
ALTERNATIVES = {
    "EXPIRATION": ["DESTRUCTION", "UTILIZATION"],
    "RECALL": ["DESTRUCTION", "UTILIZATION"],
    "VENDING": ["RETAIL"],
    "BY_SAMPLES": ["DISTANCE", "RETAIL"],
    "DISTANCE": ["RETAIL"],
    "PACKING": ["PRODUCTION_USE", "OWN_USE"],
    "MEDICAL_USE": ["OWN_USE", "OTHER"],
    "VETERINARY_USE": ["OWN_USE", "OTHER"],
    "CAR_SERVICE_USE": ["OWN_USE", "OTHER"],
    "FOOD_SERVICE": ["OWN_USE", "OTHER"],
    "RETURN": ["OTHER"],
    "MISMATCH": ["OTHER"],
}

# Первичный документ: обязателен для всех причин, кроме перечисленных.
DOC_OPTIONAL = ["BY_SAMPLES", "DISTANCE", "PACKING", "VENDING"]
DOC_NONE = ["EAS_TRADE", "STATE_CONTRACT", "STATE_SECRET"]
DOC_TYPE_NAMES = {
    "OTHER": "Прочее", "RECEIPT": "Кассовый чек", "SALES_RECEIPT": "Товарный чек",
    "CONSIGNMENT_NOTE": "Товарная накладная", "UTD": "Универсальный передаточный документ (УПД)",
    "CUSTOMS_DECLARATION": "Таможенная декларация", "DESTRUCTION_ACT": "Акт уничтожения (утраты/утилизации)",
    "DIGITAL_CERTIFICATE": "Электронный сертификат", "ORTHOPEDIC_PRODUCT_ACT": "Акт приёма-передачи товара",
}
DOC_TYPES = {
    "BEYOND_EEC_EXPORT": ["CUSTOMS_DECLARATION", "OTHER"],
    "BY_SAMPLES": ["RECEIPT", "SALES_RECEIPT", "OTHER", "CONSIGNMENT_NOTE", "UTD"],
    "DISTANCE": ["RECEIPT", "SALES_RECEIPT", "OTHER", "CONSIGNMENT_NOTE", "UTD"],
    "CONFISCATION": ["OTHER", "CONSIGNMENT_NOTE", "UTD"],
    "DESTRUCTION": ["DESTRUCTION_ACT", "OTHER"],
    "DONATION": ["CONSIGNMENT_NOTE", "OTHER"],
    "PRODUCTION_USE": ["DIGITAL_CERTIFICATE", "ORTHOPEDIC_PRODUCT_ACT", "OTHER"],
    "RETAIL": ["RECEIPT", "SALES_RECEIPT", "OTHER"],
}

# Цена (product_cost): обязательна для продаж и фасовки; для BUYER_PRICE —
# только при указанном ИНН покупателя; для остальных не заполняется.
PRICE_ACTIONS = ["RETAIL", "BY_SAMPLES", "DISTANCE", "VENDING", "PACKING"]
BUYER_PRICE_ACTIONS = ["DONATION", "OWN_USE", "PRODUCTION_USE"]

# Место деятельности (kpp / fias_id) — справочник «Проверка места
# осуществления деятельности при выводе из оборота» (True API v759.0).
# Медицинские изделия — по желанию (v733.0).
# v757.0: «Натуральный мех» и «Сладости» — обязательно для продаж и фасовки;
# табачные группы — для всех причин, кроме госконтракта и гостайны (как алкоголь).
MOD_SALES_GROUPS = ["antiseptic", "bicycle", "perfumery", "toys", "conserve", "petfood", "lp", "milk", "seafood", "meat", "furslp", "shoes", "radio", "gadgets", "vegetableoil", "sweets", "softdrinks", "construction", "water", "electronics", "tires"]
MOD_SALES_ACTIONS = ["DISTANCE", "BY_SAMPLES", "VENDING", "RETAIL", "PACKING"]
MOD_ALL_EXCEPT_STATE_GROUPS = ["alcohol", "beer", "otp", "ncp", "tobacco"]
MOD_OPTIONAL_GROUPS = ["wheelchairs"]
MOD_VET_ACTIONS = ["DONATION", "OTHER", "VETERINARY_USE", "PRODUCTION_USE", "OWN_USE", "EXPIRATION", "CONFISCATION", "DESTRUCTION", "UTILIZATION", "LOSS"]

# Трансграничная продажа в ЕАЭС: страна назначения и формат ИНН импортёра.
EAS_COUNTRIES = [["112", "Республика Беларусь"], ["398", "Республика Казахстан"],
                 ["417", "Кыргызская Республика"], ["051", "Республика Армения"]]
IMPORTER_RE = {"051": r"^\d{8}$", "112": r"^\d{9}$", "398": r"^\d{12}$", "417": r"^\d{14}$"}

RULES = {
    "actionGroups": [[g, [code for code, _n in items]] for g, items in ACTION_GROUPS],
    "actions": ACTIONS,
    "actionsShort": ACTIONS_SHORT,
    "avail": AVAIL,
    "docOptional": DOC_OPTIONAL,
    "docNone": DOC_NONE,
    "docTypeNames": DOC_TYPE_NAMES,
    "docTypes": DOC_TYPES,
    "priceActions": PRICE_ACTIONS,
    "buyerPriceActions": BUYER_PRICE_ACTIONS,
    "modSalesGroups": MOD_SALES_GROUPS,
    "modSalesActions": MOD_SALES_ACTIONS,
    "modAllExceptStateGroups": MOD_ALL_EXCEPT_STATE_GROUPS,
    "modVetActions": MOD_VET_ACTIONS,
    "modOptionalGroups": MOD_OPTIONAL_GROUPS,
    "easCountries": EAS_COUNTRIES,
    "importerRe": IMPORTER_RE,
    "alternatives": ALTERNATIVES,
}


def alternatives(action: str, pg: str) -> list:
    """Доступные для группы замены недоступной причины (названия)."""
    return [ACTIONS[a] for a in ALTERNATIVES.get(action, []) if action_allowed(a, pg)]


def action_allowed(action: str, pg: str) -> bool:
    """Причина доступна для товарной группы? Группа неизвестна — не ограничиваем."""
    r = AVAIL.get(action)
    if not r or not pg:
        return True
    if "only" in r:
        return pg in r["only"]
    return pg not in r.get("except", [])
