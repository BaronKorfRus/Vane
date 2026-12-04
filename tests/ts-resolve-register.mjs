/**
 * Регистрация хука разрешения для `node --test`.
 *
 *   node --experimental-strip-types --import ./tests/ts-resolve-register.mjs --test tests/*.test.mjs
 */
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

register('./ts-resolve.mjs', pathToFileURL(import.meta.filename));
