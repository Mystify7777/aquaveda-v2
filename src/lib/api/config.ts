const DEFAULT_DEV_API_URL = "http://localhost:5000";

export type QueryParamValue = string | number | readonly string[] | null | undefined;
export type QueryParams = Readonly<Record<string, QueryParamValue>>;

type QueryParamShape<T extends object> = {
  [K in keyof T]: T[K] extends QueryParamValue ? T[K] : never;
};

function isReadonlyStringArray(value: QueryParamValue): value is readonly string[] {
  return Array.isArray(value);
}

export function getApiBaseUrl(): string {
  const raw = process.env.NEXT_PUBLIC_API_URL || DEFAULT_DEV_API_URL;
  return raw.replace(/\\/+$/, "");
}

export function buildApiUrl<T extends object>(
  path: string,
  query?: T & QueryParamShape<T>,
): string {
  const url = new URL(
    path.startsWith("/") ? path : `/${path}`,
    getApiBaseUrl(),
  );

  if (query) {
    for (const [key, value] of Object.entries(query) as [string, QueryParamValue][]) {
      if (value !== undefined && value !== null) {
        if (isReadonlyStringArray(value)) {
          for (const item of value) url.searchParams.append(key, item);
        } else {
          url.searchParams.set(key, String(value));
        }
      }
    }
  }

  return url.toString();
}
