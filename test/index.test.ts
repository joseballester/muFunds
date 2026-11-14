import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { ERRORS, MuFundsError } from '../src/errors.ts';
import { getAssetValue, muFunds } from '../src/index.ts';
import { fakeServices } from './helpers.ts';

const noRequests = () => fakeServices(() => assert.fail('Expected no requests'));

describe('getAssetValue', () => {
  it('rejects an unknown option', () => {
    assert.throws(() => getAssetValue('unknown_option', 'asset_id', undefined, noRequests()), {
      code: 'UNKNOWN_OPTION',
    });
  });

  it('rejects an empty id', () => {
    for (const id of ['', '   ', undefined, null]) {
      assert.throws(() => getAssetValue('nav', id, undefined, noRequests()), {
        code: 'EMPTY_ID',
      });
    }
  });

  it('rejects a Sheets error value as the id', () => {
    for (const id of ['#REF!', '#N/A', ' #ERROR! ', '#NAME?', '#VALUE!', '#DIV/0!', '#NUM!', '#NULL!']) {
      assert.throws(() => getAssetValue('nav', id, 'quefondos', noRequests()), {
        code: 'ID_IS_ERROR',
        message: ERRORS.ID_IS_ERROR.message,
      });
    }
  });

  it('rejects an ISIN with a wrong check digit', () => {
    for (const id of ['IE00B03HD192', 'ie00b03hd192']) {
      assert.throws(() => getAssetValue('nav', id, undefined, noRequests()), {
        code: 'INVALID_ISIN',
        message: ERRORS.INVALID_ISIN.message,
      });
    }
  });

  it('still looks up ids that only resemble an error value', () => {
    const services = fakeServices(() => JSON.stringify({ rows: [{ ClosePrice: 10 }] }));
    assert.equal(getAssetValue('nav', 'IE00B03HD191', undefined, services), 10);
    assert.equal(getAssetValue('nav', '#REF', undefined, services), 10);
    assert.equal(services.requests.length, 2);
  });

  it('rejects an unknown source', () => {
    for (const source of ['unknown_source', 'constructor', 'morningstr-es']) {
      assert.throws(() => getAssetValue('nav', 'asset_id', source, noRequests()), {
        code: 'UNKNOWN_SOURCE',
      });
    }
  });

  it('accepts options and sources in any case, with surrounding spaces', () => {
    const services = fakeServices(() => '<html></html>');
    // Reaching the source means validation passed; the empty page is "not found".
    assert.throws(() => getAssetValue(' NAV ', 'N5396', 'QueFondos ', services), {
      code: 'ASSET_NOT_FOUND',
    });
    assert.equal(services.requests.length, 1);
  });

  it('uses Morningstar by default and for any name starting with "morningstar"', () => {
    for (const source of [
      undefined,
      null,
      '',
      'morningstar',
      'morningstar-es',
      'morningstar-uk',
      'morningstar-lu',
      'morningstar-ca',
      'Morningstar UK',
      'morningstar_es',
      'morningstar-xx',
      'MORNINGSTAR',
    ]) {
      const services = fakeServices(() => JSON.stringify({ rows: [{ ClosePrice: 10 }] }));
      assert.equal(getAssetValue('nav', 'asset_id', source, services), 10);
      assert.match(services.requests[0]!, /^https:\/\/lt\.morningstar\.com\//);
    }
  });

  it('accepts numeric ids', () => {
    const services = fakeServices(() => JSON.stringify({ rows: [{ ClosePrice: 10 }] }));
    assert.equal(getAssetValue('nav', 18568, undefined, services), 10);
    assert.match(services.requests[0]!, /&term=18568&/);
  });

  it('wraps unexpected source errors as SOURCE_UNAVAILABLE', () => {
    const services = fakeServices(() => ({
      status: 503,
      body: 'Service Unavailable',
    }));
    assert.throws(() => getAssetValue('nav', 'asset_id', undefined, services), {
      code: 'SOURCE_UNAVAILABLE',
      message: ERRORS.SOURCE_UNAVAILABLE.message,
    });
  });

  it('reports a missing value as not available', () => {
    const services = fakeServices(() => JSON.stringify({ rows: [{ ClosePrice: 10 }] }));
    assert.throws(() => getAssetValue('category', 'asset_id', undefined, services), {
      code: 'DATA_NOT_AVAILABLE',
    });
  });
});

describe('getAssetValue cache', () => {
  const screenerRow = JSON.stringify({ rows: [{ ClosePrice: 10, CategoryName: 'Equity' }] });

  it('serves every option of an asset from one lookup', () => {
    const services = fakeServices(() => screenerRow);

    assert.equal(getAssetValue('nav', 'asset_id', undefined, services), 10);
    assert.equal(getAssetValue('category', 'asset_id', undefined, services), 'Equity');
    assert.throws(() => getAssetValue('expenses', 'asset_id', undefined, services), {
      code: 'DATA_NOT_AVAILABLE',
    });

    assert.equal(services.requests.length, 1);
    assert.deepEqual([...services.cache.entries.keys()], ['v2:morningstar:asset_id']);
    assert.equal(services.cache.entries.get('v2:morningstar:asset_id')!.expirationInSeconds, 2 * 60 * 60);
  });

  it('shares entries between names of the same source', () => {
    const services = fakeServices(() => screenerRow);

    getAssetValue('nav', 'asset_id', 'morningstar-es', services);
    getAssetValue('nav', 'asset_id', ' Morningstar ', services);
    getAssetValue('nav', 'asset_id', undefined, services);

    assert.equal(services.requests.length, 1);
  });

  it('keeps assets and sources apart', () => {
    const services = fakeServices(() => '<html></html>');
    services.cache.put('v2:morningstar:N5396', JSON.stringify({ data: { nav: 1 } }), 60);
    services.cache.put('v2:quefondos:other_id', JSON.stringify({ data: { nav: 2 } }), 60);

    assert.throws(() => getAssetValue('nav', 'N5396', 'quefondos', services), { code: 'ASSET_NOT_FOUND' });

    assert.equal(services.requests.length, 1);
  });

  it('ignores entries from older cache versions', () => {
    const services = fakeServices(() => screenerRow);
    services.cache.put('v1:morningstar:asset_id', JSON.stringify({ nav: 1 }), 60);

    assert.equal(getAssetValue('nav', 'asset_id', undefined, services), 10);
    assert.equal(services.requests.length, 1);
  });

  it('caches a not-found ID for every option, for an hour', () => {
    const services = fakeServices(() => JSON.stringify({ rows: [] }));

    for (const option of ['nav', 'nav', 'date', 'category']) {
      assert.throws(() => getAssetValue(option, 'asset_id', undefined, services), {
        code: 'ASSET_NOT_FOUND',
        message: ERRORS.ASSET_NOT_FOUND.message,
      });
    }

    assert.equal(services.requests.length, 1);
    assert.equal(services.cache.entries.get('v2:morningstar:asset_id')!.expirationInSeconds, 60 * 60);
  });

  it('caches an ambiguous ID for every option, for an hour', () => {
    const services = fakeServices(() => JSON.stringify({ rows: [{ SecId: 'F1' }, { SecId: 'F2' }] }));

    for (const option of ['nav', 'nav', 'return1y']) {
      assert.throws(() => getAssetValue(option, 'asset_id', undefined, services), {
        code: 'AMBIGUOUS_ID',
        message: ERRORS.AMBIGUOUS_ID.message,
      });
    }

    assert.equal(services.requests.length, 1);
    assert.equal(services.cache.entries.get('v2:morningstar:asset_id')!.expirationInSeconds, 60 * 60);
  });

  it('throws a cached error again with the same code and internal message', () => {
    const services = fakeServices(() => JSON.stringify({ rows: [{ SecId: 'F1' }, { SecId: 'F2' }] }));

    const errors = [1, 2].map(() => {
      try {
        getAssetValue('nav', 'asset_id', undefined, services);
      } catch (error) {
        return error as MuFundsError;
      }
      return assert.fail('Expected an error');
    });

    assert.equal(services.requests.length, 1);
    const [fetched, cached] = errors;
    assert.ok(cached instanceof MuFundsError);
    assert.equal(cached.code, 'AMBIGUOUS_ID');
    assert.equal(cached.internalMessage, '2 screener results, 0 exact: F1, F2');
    assert.equal(cached.internalMessage, fetched!.internalMessage);
    assert.equal(cached.message, fetched!.message);
    assert.equal(cached.severity, fetched!.severity);
  });

  it('caches a not-found quefondos ID', () => {
    const services = fakeServices(() => '<html></html>');

    assert.throws(() => getAssetValue('nav', 'N5396', 'quefondos', services), { code: 'ASSET_NOT_FOUND' });
    assert.throws(() => getAssetValue('date', 'N5396', 'quefondos', services), { code: 'ASSET_NOT_FOUND' });

    assert.equal(services.requests.length, 1);
  });

  it('doesn’t cache a source failure, so the next lookup asks again', () => {
    const responses = [
      { status: 500, body: '' }, // Screener
      { status: 500, body: '' }, // Quote API fallback
      screenerRow,
    ];
    const services = fakeServices(() => responses.shift() ?? assert.fail('Too many requests'));

    assert.throws(() => getAssetValue('nav', 'asset_id', undefined, services), { code: 'SOURCE_UNAVAILABLE' });
    assert.equal(services.cache.entries.size, 0);
    assert.equal(getAssetValue('nav', 'asset_id', undefined, services), 10);
    assert.equal(getAssetValue('nav', 'asset_id', undefined, services), 10);

    assert.equal(services.requests.length, 3);
  });

  it('doesn’t cache a miss in the quote API fallback', () => {
    const responses = [
      { status: 500, body: '' }, // Screener
      JSON.stringify({}), // Quote API fallback doesn't know the id
      screenerRow,
    ];
    const services = fakeServices(() => responses.shift() ?? assert.fail('Too many requests'));

    assert.throws(() => getAssetValue('nav', 'asset_id', undefined, services), { code: 'SOURCE_UNAVAILABLE' });
    assert.equal(services.cache.entries.size, 0);
    assert.equal(getAssetValue('nav', 'asset_id', undefined, services), 10);

    assert.equal(services.requests.length, 3);
  });

  it('doesn’t cache the daily quota error', () => {
    let fetches = 0;
    const services = fakeServices(() => assert.fail('Replaced below'));
    services.fetch = () => {
      fetches++;
      throw new MuFundsError('QUOTA_EXCEEDED');
    };

    assert.throws(() => getAssetValue('nav', 'asset_id', undefined, services), { code: 'QUOTA_EXCEEDED' });
    assert.throws(() => getAssetValue('nav', 'asset_id', undefined, services), { code: 'QUOTA_EXCEEDED' });

    assert.equal(fetches, 2);
    assert.equal(services.cache.entries.size, 0);
  });
});

describe('muFunds', () => {
  // Stand-ins for the Apps Script globals, which Node doesn't have.
  const scope = globalThis as { Logger?: unknown; UrlFetchApp?: unknown; CacheService?: unknown };
  const logged: { level: 'log' | 'severe'; entry: LogEntry }[] = [];

  beforeEach(() => {
    logged.length = 0;
    scope.Logger = {
      log: (entry: LogEntry) => logged.push({ level: 'log', entry }),
      severe: (entry: LogEntry) => logged.push({ level: 'severe', entry }),
    };
    scope.UrlFetchApp = {
      fetch: () => {
        throw new Error('DNS error: www.quefondos.com');
      },
    };
  });

  afterEach(() => {
    delete scope.Logger;
    delete scope.UrlFetchApp;
    delete scope.CacheService;
  });

  it('logs expected errors at INFO with Logger.log', () => {
    assert.throws(() => muFunds('unknown_option', 'asset_id', 'quefondos'), {
      message: ERRORS.UNKNOWN_OPTION.message,
    });

    assert.equal(logged.length, 1);
    const { level, entry } = logged[0]!;
    assert.equal(level, 'log');
    assert.deepEqual(entry, {
      outcome: 'UNKNOWN_OPTION',
      errorCode: 'UNKNOWN_OPTION',
      message: 'Unknown option',
      userMessage: ERRORS.UNKNOWN_OPTION.message,
      context: {
        option: 'unknown_option',
        id: 'asset_id',
        source: 'quefondos',
        stack: entry.context.stack,
      },
    });
  });

  it("doesn't log errors with NONE severity", () => {
    assert.throws(() => muFunds('nav', '  ', 'quefondos'), {
      message: ERRORS.EMPTY_ID.message,
    });
    assert.throws(() => muFunds('nav', '#REF!', 'quefondos'), {
      message: ERRORS.ID_IS_ERROR.message,
    });

    assert.equal(logged.length, 0);
  });

  it('logs successful calls at INFO with the source and whether the cache served them', () => {
    const cache = new Map<string, string>();
    scope.CacheService = {
      getScriptCache: () => ({
        get: (key: string) => cache.get(key) ?? null,
        put: (key: string, value: string) => cache.set(key, value),
      }),
    };
    scope.UrlFetchApp = {
      fetch: () => ({
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ rows: [{ ClosePrice: 10 }] }),
      }),
    };

    assert.equal(muFunds('nav', 'asset_id', 'Morningstar UK'), 10);
    assert.equal(muFunds('NAV', 'asset_id', undefined), 10);

    assert.deepEqual(logged, [
      {
        level: 'log',
        entry: {
          outcome: 'OK',
          message: 'OK: nav of asset_id from morningstar',
          context: {
            option: 'nav',
            id: 'asset_id',
            source: 'Morningstar UK',
            resolvedSource: 'morningstar',
            cacheHit: false,
          },
        },
      },
      {
        level: 'log',
        entry: {
          outcome: 'OK',
          message: 'OK: NAV of asset_id from morningstar (cached)',
          context: { option: 'NAV', id: 'asset_id', source: undefined, resolvedSource: 'morningstar', cacheHit: true },
        },
      },
    ]);
  });

  it('logs the source and cache state of a failed lookup', () => {
    assert.throws(() => muFunds('nav', 'N5396', 'quefondos'), { message: ERRORS.SOURCE_UNAVAILABLE.message });
    assert.throws(() => muFunds('nav', 'asset_id', 'unknown_source'), { message: ERRORS.UNKNOWN_SOURCE.message });

    assert.equal(logged[0]!.entry.outcome, 'SOURCE_UNAVAILABLE');
    assert.equal(logged[0]!.entry.context.resolvedSource, 'quefondos');
    assert.equal(logged[0]!.entry.context.cacheHit, false);
    // Stopped before resolving the source, so neither is known.
    assert.equal(logged[1]!.entry.outcome, 'UNKNOWN_SOURCE');
    assert.equal('resolvedSource' in logged[1]!.entry.context, false);
    assert.equal('cacheHit' in logged[1]!.entry.context, false);
  });

  it('shows unexpected errors as SOURCE_UNAVAILABLE and logs the original at ERROR', () => {
    assert.throws(() => muFunds('nav', 'N5396', 'quefondos'), {
      message: ERRORS.SOURCE_UNAVAILABLE.message,
    });

    assert.equal(logged.length, 1);
    const { level, entry } = logged[0]!;
    assert.equal(level, 'severe');
    assert.equal(entry.errorCode, 'SOURCE_UNAVAILABLE');
    assert.equal('severity' in entry, false);
    assert.equal(entry.message, 'Error: DNS error: www.quefondos.com');
    assert.equal(entry.userMessage, ERRORS.SOURCE_UNAVAILABLE.message);
    // The stack of the original error, not of the wrapper.
    assert.match(entry.context.stack ?? '', /^Error: DNS error/);
  });

  it('shows the daily UrlFetch quota as QUOTA_EXCEEDED, logs it at INFO and skips the fallback', () => {
    let fetches = 0;
    scope.UrlFetchApp = {
      fetch: () => {
        fetches++;
        throw new Error('Service invoked too many times for one day: urlfetch.');
      },
    };

    assert.throws(() => muFunds('nav', 'IE00B03HD191', undefined), {
      message: ERRORS.QUOTA_EXCEEDED.message,
    });

    // The Morningstar quote API fallback would hit the same quota, so it isn't tried.
    assert.equal(fetches, 1);
    assert.equal(logged.length, 1);
    const { level, entry } = logged[0]!;
    assert.equal(level, 'log');
    assert.equal(entry.errorCode, 'QUOTA_EXCEEDED');
    assert.equal(entry.message, 'Error: Service invoked too many times for one day: urlfetch.');
    assert.equal(entry.userMessage, ERRORS.QUOTA_EXCEEDED.message);
  });
});

interface LogEntry {
  outcome: string;
  errorCode?: string;
  message: string;
  userMessage?: string;
  context: {
    option?: unknown;
    id?: unknown;
    source?: unknown;
    resolvedSource?: string;
    cacheHit?: boolean;
    stack?: string;
  };
}
