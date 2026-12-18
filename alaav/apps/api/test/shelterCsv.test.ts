import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseCsv, rowsToShelters } from '../src/scripts/shelterCsv.js';

const HEADER = 'ns_code,name,area,lat,lng,capacity_men,capacity_women,capacity_family,free_men,free_women,free_family,wheelchair,medical_desk';

describe('shelter CSV import', () => {
  it('parses quoted fields with commas, quotes and CRLF', () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n1,2,3\r\n')).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
  });

  it('builds shelters from valid rows', () => {
    const { shelters, errors } = rowsToShelters(`${HEADER}\n050,"Kasturba Nagar, Shahdara",Shahdara,28.6706,77.2958,110,0,0,3,,,yes,no\n`);
    expect(errors).toEqual([]);
    expect(shelters[0]).toMatchObject({
      shelterId: 'NS050', name: 'Kasturba Nagar, Shahdara', capacity: { men: 110, women: 0, family: 0 },
      available: { men: 3, women: 0, family: 0 }, wheelchairAccessible: true, medicalDesk: false,
    });
  });

  it('rejects bad rows with line-level messages and keeps the good ones', () => {
    const csv = [
      HEADER,
      '1,Good,X,28.6,77.2,10,0,0,1,0,0,,',
      '2,No coords,X,,,10,0,0,,,,,',
      '3,Swapped,X,77.2,28.6,10,0,0,,,,,',
      '1,Duplicate,X,28.6,77.2,10,0,0,,,,,',
      '4,Overfull,X,28.6,77.2,10,0,0,11,0,0,,',
      '5,Zero,X,28.6,77.2,0,0,0,,,,,',
    ].join('\n');
    const { shelters, errors } = rowsToShelters(csv);
    expect(shelters.map((s) => s.shelterId)).toEqual(['NS001']);
    expect(errors).toHaveLength(5);
    expect(errors.join('\n')).toMatch(/Line 3 .*add lat\/lng/);
    expect(errors.join('\n')).toMatch(/outside Delhi/);
    expect(errors.join('\n')).toMatch(/duplicate/);
    expect(errors.join('\n')).toMatch(/exceeds capacity/);
    expect(errors.join('\n')).toMatch(/capacity is 0/);
  });

  it('reports missing columns', () => {
    expect(rowsToShelters('ns_code,name\n1,a').errors[0]).toMatch(/Missing columns: lat, lng/);
  });

  it('the shipped template parses and asks for coordinates', () => {
    const { shelters, errors } = rowsToShelters(readFileSync(new URL('../../../data/shelters.template.csv', import.meta.url), 'utf8'));
    expect(shelters).toEqual([]);
    expect(errors).toHaveLength(3);
    expect(errors.every((e) => /add lat\/lng/.test(e))).toBe(true);
  });
});
