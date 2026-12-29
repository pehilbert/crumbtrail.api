import { z } from 'zod';

export interface PageRequest {
  page: number;
  pageSize: number;
}

/** The page fields every paginated response starts with. */
export const pageInfoShape = {
  page: z.int(),
  pageStartRecord: z.int(),
  pageEndRecord: z.int(),
  pageRecords: z.int(),
  totalRecords: z.int(),
};
export type PageInfo = z.infer<z.ZodObject<typeof pageInfoShape>>;

/** The start, end and page counts are 0 on an empty page. */
export function toPageInfo(
  { page, pageSize }: PageRequest,
  pageRecords: number,
  totalRecords: number,
): PageInfo {
  const before = (page - 1) * pageSize;
  return {
    page,
    pageStartRecord: pageRecords > 0 ? before + 1 : 0,
    pageEndRecord: pageRecords > 0 ? before + pageRecords : 0,
    pageRecords,
    totalRecords,
  };
}
