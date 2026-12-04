"""Латинские термины → русское произношение для Silero.

Silero v5 CIS base читает только кириллицу: «FastAPI» и «PostgreSQL»
пропускаются целиком. Поэтому латинские слова заменяются русской записью:
известные термины — по словарю, незнакомые — транслитерацией, аббревиатуры —
по названиям букв. Это подготовка текста, а не перевод: смысл и порядок слов
не меняются.
"""
import re

from ru_numbers import expand_numbers

# Частые технические термины: как их реально произносят по-русски.
_TERMS = {
    'fastapi': 'Фастапи',
    'postgresql': 'Постгрес',
    'postgres': 'Постгрес',
    'docker': 'Докер',
    'api': 'АПИ',
    'http': 'эйч-ти-ти-пи',
    'https': 'эйч-ти-ти-пи-эс',
    'json': 'джейсон',
    'sql': 'эс-ку-эль',
    'javascript': 'джаваскрипт',
    'typescript': 'тайпскрипт',
    'github': 'гитхаб',
    'gitlab': 'гитлаб',
    'openai': 'опенэйай',
    'silero': 'силеро',
    'ruaccent': 'руакцент',
    'vane': 'вейн',
    'node.js': 'нод',
    'next.js': 'некст',
    'react': 'реакт',
    'python': 'пайтон',
    'linux': 'линукс',
    'windows': 'виндоус',
    'macos': 'макос',
    'cpu': 'си-пи-ю',
    'gpu': 'джи-пи-ю',
    'ram': 'рам',
    'ssd': 'эс-эс-ди',
    'gb': 'гигабайт',
    'mb': 'мегабайт',
    'kb': 'килобайт',
    'ms': 'миллисекунд',
    'kg': 'килограмм',
    'km': 'километр',
}

# Диграфы важнее одиночных букв: sh → ш, ch → ч, ck → к.
_DIGRAPHS = (
    ('shch', 'щ'),
    ('sch', 'щ'),
    ('sh', 'ш'),
    ('ch', 'ч'),
    ('zh', 'ж'),
    ('kh', 'х'),
    ('th', 'т'),
    ('ph', 'ф'),
    ('gh', 'г'),
    ('ck', 'к'),
    ('oo', 'у'),
    ('ee', 'и'),
    ('ya', 'я'),
    ('yu', 'ю'),
    ('yo', 'ё'),
    ('ja', 'я'),
    ('ju', 'ю'),
    ('je', 'е'),
    ('ai', 'ай'),
    ('ei', 'ей'),
    ('ou', 'оу'),
    ('au', 'ау'),
)

_LETTERS = {
    'a': 'а',
    'b': 'б',
    'c': 'к',
    'd': 'д',
    'e': 'е',
    'f': 'ф',
    'g': 'г',
    'h': 'х',
    'i': 'и',
    'j': 'дж',
    'k': 'к',
    'l': 'л',
    'm': 'м',
    'n': 'н',
    'o': 'о',
    'p': 'п',
    'q': 'к',
    'r': 'р',
    's': 'с',
    't': 'т',
    'u': 'у',
    'v': 'в',
    'w': 'в',
    'x': 'кс',
    'y': 'и',
    'z': 'з',
}

# Названия латинских букв для аббревиатур.
_LETTER_NAMES = {
    'a': 'эй',
    'b': 'би',
    'c': 'си',
    'd': 'ди',
    'e': 'и',
    'f': 'эф',
    'g': 'джи',
    'h': 'эйч',
    'i': 'ай',
    'j': 'джей',
    'k': 'кей',
    'l': 'эл',
    'm': 'эм',
    'n': 'эн',
    'o': 'о',
    'p': 'пи',
    'q': 'кью',
    'r': 'ар',
    's': 'эс',
    't': 'ти',
    'u': 'ю',
    'v': 'ви',
    'w': 'дабл-ю',
    'x': 'экс',
    'y': 'уай',
    'z': 'зед',
}

_LATIN_WORD = re.compile(r'\b[A-Za-z][A-Za-z0-9.+#-]*\b')


def _transliterate(word):
    key = word.lower()

    if key in _TERMS:
        return _TERMS[key]

    if word.isupper() and 2 <= len(word) <= 6:
        return '-'.join(_LETTER_NAMES.get(letter, letter) for letter in key)

    text = key
    for source, target in _DIGRAPHS:
        text = text.replace(source, target)

    spoken = ''.join(_LETTERS.get(letter, letter) for letter in text)
    # Двойные согласные на стыке транслитерации не нужны: «доккер» → «докер».
    return re.sub(r'([бвгдзклмнпрстфхцчшщ])\1+', r'\1', spoken)


def transliterate_terms(text):
    """Заменить латинские слова русской записью."""
    if not text:
        return text

    return _LATIN_WORD.sub(lambda match: _transliterate(match.group(0)), text)


def prepare_for_speech(text):
    """Полная подготовка: числа словами, затем латиница по-русски."""
    return transliterate_terms(expand_numbers(text))
