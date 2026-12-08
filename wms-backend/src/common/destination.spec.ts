import {
  normalizeCaProvince,
  normalizeCountry,
  normalizeDestination,
  parseWarehouseAddress,
} from './destination';

describe('destination & warehouse address tax normalizer', () => {
  it('normalizes all 13 Canadian provinces/territories across codes, names, case, and diacritics', () => {
    const cases: Array<[string, string]> = [
      ['ON', 'ON'],
      ['Ontario', 'ON'],
      ['  ontario  ', 'ON'],
      ['QC', 'QC'],
      ['Quebec', 'QC'],
      ['Québec', 'QC'],
      ['BC', 'BC'],
      ['British Columbia', 'BC'],
      ['AB', 'AB'],
      ['Alberta', 'AB'],
      ['MB', 'MB'],
      ['Manitoba', 'MB'],
      ['SK', 'SK'],
      ['Saskatchewan', 'SK'],
      ['NS', 'NS'],
      ['Nova Scotia', 'NS'],
      ['NB', 'NB'],
      ['New Brunswick', 'NB'],
      ['NL', 'NL'],
      ['Newfoundland and Labrador', 'NL'],
      ['PE', 'PE'],
      ['PEI', 'PE'],
      ['Prince Edward Island', 'PE'],
      ['NT', 'NT'],
      ['NU', 'NU'],
      ['YT', 'YT'],
    ];

    for (const [raw, expected] of cases) {
      expect(normalizeCaProvince(raw)).toBe(expected);
      expect(normalizeDestination('Canada', raw)).toEqual({
        countryCode: 'CA',
        jurisdiction: expected,
      });
    }
  });

  it('never falls back to a national CA rate when province is missing or invalid', () => {
    expect(normalizeDestination('CA', null)).toEqual({ countryCode: null, jurisdiction: null });
    expect(normalizeDestination('CA', 'UnknownProvince')).toEqual({
      countryCode: null,
      jurisdiction: null,
    });
    expect(normalizeDestination('ZZ', 'ON')).toEqual({ countryCode: null, jurisdiction: null });
  });

  it('maps non-CA countries to country-level jurisdiction keys', () => {
    expect(normalizeCountry('Australia')).toBe('AU');
    expect(normalizeDestination('Australia', 'New South Wales')).toEqual({
      countryCode: 'AU',
      jurisdiction: 'AU',
    });
    expect(normalizeDestination('New Zealand', 'Auckland')).toEqual({
      countryCode: 'NZ',
      jurisdiction: 'NZ',
    });
    expect(normalizeDestination('United States', 'California')).toEqual({
      countryCode: 'US',
      jurisdiction: 'US',
    });
  });

  it('parses structured slash-delimited warehouse addresses and rejects free text', () => {
    expect(parseWarehouseAddress('CA/BC/Richmond//Dock 3///V7A 4X1')).toEqual({
      countryCode: 'CA',
      jurisdiction: 'BC',
    });
    expect(parseWarehouseAddress('CA/ON/Mississauga//Unit 2')).toEqual({
      countryCode: 'CA',
      jurisdiction: 'ON',
    });
    expect(parseWarehouseAddress('AU/NSW/Villawood//Bay 1')).toEqual({
      countryCode: 'AU',
      jurisdiction: 'AU',
    });
    expect(parseWarehouseAddress('NZ/AKL/Auckland//Main')).toEqual({
      countryCode: 'NZ',
      jurisdiction: 'NZ',
    });
    // Free-text or non-ISO2 prefix must resolve to unresolved (triggering warning + provisional)
    expect(parseWarehouseAddress('Canada/ON/Toronto')).toEqual({
      countryCode: null,
      jurisdiction: null,
    });
    expect(parseWarehouseAddress('123 Main Street')).toEqual({
      countryCode: null,
      jurisdiction: null,
    });
    expect(parseWarehouseAddress(null)).toEqual({ countryCode: null, jurisdiction: null });
    expect(parseWarehouseAddress('')).toEqual({ countryCode: null, jurisdiction: null });
    expect(parseWarehouseAddress('   /   ')).toEqual({ countryCode: null, jurisdiction: null });
  });

  it('treats whitespace-only country or province inputs as unresolved (ablation regression)', () => {
    expect(normalizeDestination('   ', 'ON')).toEqual({ countryCode: null, jurisdiction: null });
    expect(normalizeDestination('CA', '   ')).toEqual({ countryCode: null, jurisdiction: null });
    expect(normalizeDestination('  ca ', '  on  ')).toEqual({ countryCode: 'CA', jurisdiction: 'ON' });
  });
});
