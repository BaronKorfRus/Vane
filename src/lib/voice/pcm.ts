/**
 * Разбор и проверка PCM для `/api/transcribe`.
 *
 * Формат закреплён спецификацией: 16 кГц, mono, float32 little-endian.
 * Тело проверяется целиком до загрузки модели:
 *   - непустое и кратное четырём байтам (иначе float не читается);
 *   - размер не больше 60 с записи (3 840 000 байт);
 *   - без NaN и бесконечностей;
 *   - каждый сэмпл в диапазоне от −1 до 1.
 *
 * Почему не доверяем клиенту: браузерный ресемплер в норме даёт эти значения,
 * но обрезанное тело или ошибка декодирования дают мусор, на котором модель
 * либо упадёт, либо вернёт бессмыслицу за деньги.
 */
import { PcmError } from './errors';
import { MAX_PCM_BYTES } from './limits';

const isFiniteSample = (value: number): boolean =>
  Number.isFinite(value) && value >= -1 && value <= 1;

export const parsePcmBody = (buffer: Buffer): Float32Array => {
  if (buffer.length === 0) {
    throw new PcmError('invalid_request', 'Empty PCM body');
  }

  if (buffer.length % 4 !== 0) {
    throw new PcmError(
      'invalid_request',
      'PCM body length is not a multiple of 4 bytes',
    );
  }

  if (buffer.length > MAX_PCM_BYTES) {
    // Проверяется здесь тоже (а не только при чтении тела), чтобы разбор
    // не материализовал массив на сотни мегабайт.
    throw new PcmError('too_large', 'PCM body exceeds the limit');
  }

  const sampleCount = buffer.length / 4;
  const samples = new Float32Array(sampleCount);

  for (let i = 0; i < sampleCount; i++) {
    const value = buffer.readFloatLE(i * 4);

    if (!isFiniteSample(value)) {
      throw new PcmError(
        'invalid_request',
        `PCM sample ${i} is not a finite value in [-1, 1]`,
      );
    }

    samples[i] = value;
  }

  return samples;
};
