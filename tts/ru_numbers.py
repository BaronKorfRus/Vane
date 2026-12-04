"""Числа, даты и проценты словами для русского синтеза.

Silero v5 CIS base не произносит цифры: «Версия 2.6.1» превращается в
«Версия …» без чисел. Поэтому перед разметкой ударений числа раскрываются
словами, а уже потом RUAccent расставляет ударения.

Правила:
  - «3 марта 2026 года» → «третьего марта две тысячи двадцать шестого года»;
  - «в 2026 году» → «в две тысячи двадцать шестом году»;
  - «2.6.1» → «два точка шесть точка один»;
  - «12,5 %» → «двенадцать точка пять процента»;
  - «100 рублей» → «сто рублей».
"""
import re

from num2words import num2words

_MONTHS = (
    'января',
    'февраля',
    'марта',
    'апреля',
    'мая',
    'июня',
    'июля',
    'августа',
    'сентября',
    'октября',
    'ноября',
    'декабря',
)

_MONTH_PATTERN = '|'.join(_MONTHS)

_DATE = re.compile(
    r'\b([1-9]|[12]\d|3[01])\s+(' + _MONTH_PATTERN + r')'
    r'(?:\s+(\d{4}))?(?:\s+года)?'
)
_YEAR = re.compile(r'\b(1\d{3}|20\d{2}|2100)\s+(года|году|год)\b')
_VERSION = re.compile(r'\b\d+(?:\.\d+)+\b')
_PERCENT = re.compile(r'(\d+(?:,\d+)?)\s*%')
_DECIMAL = re.compile(r'\b(\d+),(\d+)\b')
_INTEGER = re.compile(r'\b\d+\b')

_CASE_BY_WORD = {
    'года': 'genitive',
    'году': 'prepositional',
    'год': 'nominative',
}


def _ordinal(n, case):
    """Порядковое числительное в нужном падеже (последнее слово)."""
    words = num2words(n, lang='ru', to='ordinal').split()
    last = words[-1]

    if case == 'genitive':
        if last.endswith('ий'):
            last = last[:-2] + 'ьего'
        elif last.endswith(('ый', 'ой')):
            last = last[:-2] + 'ого'
    elif case == 'prepositional':
        if last.endswith('ий'):
            last = last[:-2] + 'ьем'
        elif last.endswith(('ый', 'ой')):
            last = last[:-2] + 'ом'

    words[-1] = last
    return ' '.join(words)


def _cardinal(n):
    return num2words(n, lang='ru')


def _fraction_digits(fraction):
    return ' '.join(_cardinal(int(digit)) for digit in fraction)


def _percent_form(number_text):
    if ',' in number_text:
        return 'процента'

    value = int(number_text)

    if value % 100 in (11, 12, 13, 14):
        return 'процентов'
    if value % 10 == 1:
        return 'процент'
    if value % 10 in (2, 3, 4):
        return 'процента'
    return 'процентов'


def _replace_date(match):
    day = int(match.group(1))
    month = match.group(2)
    year = match.group(3)

    out = f"{_ordinal(day, 'genitive')} {month}"

    if year:
        out += f" {_ordinal(int(year), 'genitive')} года"

    return out


def _replace_year(match):
    value = int(match.group(1))
    word = match.group(2)
    return f"{_ordinal(value, _CASE_BY_WORD[word])} {word}"


def _replace_version(match):
    parts = match.group(0).split('.')
    return ' точка '.join(_cardinal(int(part)) for part in parts)


def _replace_percent(match):
    number_text = match.group(1)

    if ',' in number_text:
        whole, fraction = number_text.split(',', 1)
        spoken = f"{_cardinal(int(whole))} точка {_fraction_digits(fraction)}"
    else:
        spoken = _cardinal(int(number_text))

    return f"{spoken} {_percent_form(number_text)}"


def _replace_decimal(match):
    whole = _cardinal(int(match.group(1)))
    fraction = _fraction_digits(match.group(2))
    return f"{whole} точка {fraction}"


def expand_numbers(text):
    """Раскрыть числа словами, не трогая уже написанные слова."""
    if not text:
        return text

    text = _DATE.sub(_replace_date, text)
    text = _YEAR.sub(_replace_year, text)
    text = _VERSION.sub(_replace_version, text)
    text = _PERCENT.sub(_replace_percent, text)
    text = _DECIMAL.sub(_replace_decimal, text)
    text = _INTEGER.sub(lambda match: _cardinal(int(match.group(0))), text)

    return text
