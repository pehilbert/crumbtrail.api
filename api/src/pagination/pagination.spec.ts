import { toPageInfo } from './pagination.js';

describe('toPageInfo', () => {
  it('counts records from the start of the results', () => {
    expect(toPageInfo({ page: 3, pageSize: 20 }, 5, 45)).toEqual({
      page: 3,
      pageStartRecord: 41,
      pageEndRecord: 45,
      pageRecords: 5,
      totalRecords: 45,
    });
  });

  it('uses 0 for the start, end and count of an empty page', () => {
    expect(toPageInfo({ page: 4, pageSize: 20 }, 0, 45)).toEqual({
      page: 4,
      pageStartRecord: 0,
      pageEndRecord: 0,
      pageRecords: 0,
      totalRecords: 45,
    });
  });
});
