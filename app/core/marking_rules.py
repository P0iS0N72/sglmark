"""Общие правила маркировки: товарные группы, партионный учёт, атрибуты
отчёта о нанесении — единственный источник для сервера и интерфейса.

Сервер импортирует отсюда (app/core/config.py, party_numbers, suz_reports),
интерфейс получает RULES как глобальную MK_RULES: её кладёт в бандл сборщик
статики tools/build_static.py. Модуль без зависимостей — его импортирует
и сборщик.
"""
from __future__ import annotations

# Справочник товарных групп.
# Источник — API СУЗ 3.0 (ред. 68, справочник 5.3.1.16), сверено с True API v759.0.
# Только группы СУЗ: группы, которые есть лишь в True API (alcohol, furs-14,
# pharmaraw), сломали бы заказ КМ.
# noinspection SpellCheckingInspection
PRODUCT_GROUPS = [
    {"code": 1, "alias": "lp", "name": "Лёгкая промышленность"},
    {"code": 2, "alias": "shoes", "name": "Обувные товары"},
    {"code": 3, "alias": "tobacco", "name": "Табачная продукция"},
    {"code": 4, "alias": "perfumery", "name": "Духи и туалетная вода"},
    {"code": 5, "alias": "tires", "name": "Шины и покрышки пневматические резиновые новые"},
    {"code": 6, "alias": "electronics", "name": "Фотокамеры (кроме кинокамер), фотовспышки и лампы-вспышки"},
    {"code": 7, "alias": "pharma", "name": "Лекарственные препараты для медицинского применения"},
    {"code": 8, "alias": "milk", "name": "Молочная продукция"},
    {"code": 9, "alias": "bicycle", "name": "Велосипеды и велосипедные рамы"},
    {"code": 10, "alias": "wheelchairs", "name": "Медицинские изделия"},
    {"code": 12, "alias": "otp", "name": "Альтернативная табачная продукция"},
    {"code": 13, "alias": "water", "name": "Питьевая вода"},
    {"code": 15, "alias": "beer", "name": "Пиво, напитки, изготавливаемые на основе пива и слабоалкогольные напитки"},
    {"code": 16, "alias": "ncp", "name": "Никотиносодержащая продукция"},
    {"code": 17, "alias": "bio", "name": "Специализированная пищевая продукция и БАД к пище"},
    {"code": 19, "alias": "antiseptic", "name": "Антисептики и дезинфицирующие средства"},
    {"code": 20, "alias": "petfood", "name": "Корма для животных"},
    {"code": 21, "alias": "seafood", "name": "Морепродукты"},
    {"code": 22, "alias": "nabeer", "name": "Безалкогольное пиво"},
    {"code": 23, "alias": "softdrinks", "name": "Соковая продукция и безалкогольные напитки"},
    {"code": 25, "alias": "meat", "name": "Мясные изделия"},
    {"code": 26, "alias": "vetpharma", "name": "Ветеринарные препараты"},
    {"code": 27, "alias": "toys", "name": "Игры и игрушки для детей"},
    {"code": 28, "alias": "radio", "name": "Радиоэлектронная продукция"},
    {"code": 31, "alias": "titan", "name": "Титановая металлопродукция"},
    {"code": 32, "alias": "conserve", "name": "Консервированная продукция"},
    {"code": 33, "alias": "vegetableoil", "name": "Растительные масла"},
    {"code": 34, "alias": "opticfiber", "name": "Оптоволокно и оптоволоконная продукция"},
    {"code": 35, "alias": "chemistry", "name": "Косметика, бытовая химия и товары личной гигиены"},
    {"code": 36, "alias": "books", "name": "Печатная продукция"},
    {"code": 37, "alias": "grocery", "name": "Бакалейная продукция"},
    {"code": 39, "alias": "construction", "name": "Строительные материалы"},
    {"code": 40, "alias": "fire", "name": "Средства обеспечения пожарной безопасности и пожаротушения"},
    {"code": 41, "alias": "heater", "name": "Отопительные приборы"},
    {"code": 42, "alias": "cableraw", "name": "Кабельно-проводниковая продукция"},
    {"code": 43, "alias": "autofluids", "name": "Моторные масла"},
    {"code": 44, "alias": "polymer", "name": "Полимерные трубы"},
    {"code": 45, "alias": "sweets", "name": "Сладости и кондитерские изделия"},
    {"code": 48, "alias": "carparts", "name": "Автозапчасти и комплектующие транспортных средств"},
    {"code": 49, "alias": "furslp", "name": "Натуральный мех"},
    {"code": 50, "alias": "nicotindev", "name": "Радиоэлектронная продукция. Электронные системы доставки никотина"},
    {"code": 51, "alias": "gadgets", "name": "Радиоэлектронная продукция. Ноутбуки и смартфоны"},
    {"code": 52, "alias": "frozen", "name": "Полуфабрикаты и замороженные продукты"},
    {"code": 53, "alias": "fertilizers", "name": "Удобрения в потребительской упаковке"},
    {"code": 54, "alias": "homeware", "name": "Товары для дома и интерьера"},
    {"code": 55, "alias": "vetbio", "name": "Кормовые добавки"},
    {"code": 57, "alias": "industrial", "name": "Промышленное оборудование"},
    {"code": 59, "alias": "pyrotechnics", "name": "Пиротехнические изделия"},
]

# Партионный учёт: группы, где ЦРПТ генерирует и резервирует номера партий
# (True API v759.0, п. 4.4: «Корма для животных» — с v753.0, «Молочная
# продукция», «Сладости» — с v737.0). Группа определяется по GTIN
# (_pg_for_gtin в app/routers/party_numbers.py), иначе ГИС МТ отвечает 400
# «Метод недоступен для указанной товарной группы».
PARTY_NUMBER_GROUPS = ("milk", "sweets", "petfood")

# Номер партии (batchNumber) в отчёте о нанесении — API СУЗ 3.0, ред. 68:
# молоко (Таблица 135), сладости, корма, мясные изделия (Таблица 168).
# Формат везде один: GTIN(14) + дата производства ГГММДД + внутренний номер 1–12.
BATCH_GROUPS = ("milk", "sweets", "petfood", "meat")
# Мясные изделия: методов резерва у группы нет — номер собирает сам участник
# оборота. По СУЗ ред. 68 обязателен с 30.10.2026, но фактически требование
# ещё не действует — пока необязателен (вернуть "meat" в BATCH_REQUIRED_GROUPS).
BATCH_SELF_GROUPS = ("meat",)
BATCH_REQUIRED_GROUPS: tuple = ()
# Молоко: обязателен с 01.11.2026 при сроке годности > 40 суток, с 01.03.2027 —
# для всей продукции; номер должен быть в резерве.
MILK_BATCH_ALL_FROM = "2027-03-01"
MILK_BATCH_LONG_DAYS = 40

PG_NAMES = {g["alias"]: g["name"] for g in PRODUCT_GROUPS}

# Устаревший алиас группы → актуальный. Карточки и настройки СУЗ переносятся
# при старте (app/stores/state.py); в старых заказах и документах алиас
# остаётся прежним — интерфейс показывает его под актуальным названием.
PRODUCT_GROUP_RENAMES = {
    "cosmetics": "chemistry",
    "radioelectronics": "radio",
    "furs": "furslp",
    "canned": "conserve",
    "pet": "petfood",
}

# Отчёт о нанесении: атрибут срока годности зависит от группы. У молока
# (API СУЗ 3.0, Таблица 134) — expDate, expirationDate там нет; у остальных
# — expirationDate. expDate72 (срок хранения меньше 72 часов, есть у молока и
# с ред. 67 у мяса) и expDateConditions не формируются: в интерфейсе только
# дата без времени.
EXP_DATE_ATTR = {"milk": "expDate"}
EXP_DATE_ATTR_DEFAULT = "expirationDate"


def exp_date_attr(pg: str) -> str:
    return EXP_DATE_ATTR.get(pg, EXP_DATE_ATTR_DEFAULT)


RULES = {
    "productGroups": PRODUCT_GROUPS,
    "partyGroups": list(PARTY_NUMBER_GROUPS),
    "batchGroups": list(BATCH_GROUPS),
    "batchSelfGroups": list(BATCH_SELF_GROUPS),
    "batchRequiredGroups": list(BATCH_REQUIRED_GROUPS),
    "milkBatchAllFrom": MILK_BATCH_ALL_FROM,
    "milkBatchLongDays": MILK_BATCH_LONG_DAYS,
    "groupRenames": PRODUCT_GROUP_RENAMES,
    "expDateAttr": EXP_DATE_ATTR,
    "expDateAttrDefault": EXP_DATE_ATTR_DEFAULT,
}
