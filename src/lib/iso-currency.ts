// ISO 4217 current currency and funds list, published 2026-09-17 by SIX (maintenance agency).
// https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml
// Codes with no defined minor unit are excluded: they cannot represent decimal amounts.
const codesByMinorUnit = [
  [0, 'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF'],
  [
    2,
    'AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BMD BND BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF CHE CHF CHW CNY COP COU CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD USN UYU UZS VED VES WST XAD XCD XCG YER ZAR ZMW ZWG'
  ],
  [3, 'BHD IQD JOD KWD LYD OMR TND'],
  [4, 'CLF UYW']
] as const;

export const currencyMinorUnits = new Map<string, number>(
  codesByMinorUnit.flatMap(([minorUnits, codes]) =>
    codes.split(' ').map((code) => [code, minorUnits] as const)
  )
);

export type CurrencyAffix = {
  symbol: string;
  position: 'prefix' | 'suffix';
  space: boolean;
};

const affixCache = new Map<string, CurrencyAffix>();

export function currencyAffix(currency: string, locale?: string): CurrencyAffix {
  const key = `${locale ?? ''}:${currency}`;
  const cached = affixCache.get(key);
  if (cached) return cached;
  let result: CurrencyAffix;
  try {
    const parts = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol'
    }).formatToParts(0);
    const currencyIndex = parts.findIndex((part) => part.type === 'currency');
    const integerIndex = parts.findIndex((part) => part.type === 'integer');
    const symbol = currencyIndex >= 0 ? parts[currencyIndex].value : currency;
    const position = currencyIndex > integerIndex && integerIndex >= 0 ? 'suffix' : 'prefix';
    const between =
      currencyIndex >= 0 && integerIndex >= 0
        ? parts.slice(
            Math.min(currencyIndex, integerIndex) + 1,
            Math.max(currencyIndex, integerIndex)
          )
        : [];
    const space = between.some((part) => part.type === 'literal' && /\s/.test(part.value));
    result = { symbol, position, space };
  } catch {
    result = { symbol: currency, position: 'prefix', space: true };
  }
  affixCache.set(key, result);
  return result;
}

export type CurrencyFormatStyle = 'symbol' | 'code' | 'accounting';

export type CurrencyFormatOptions = {
  style?: CurrencyFormatStyle;
  trimZeros?: boolean;
  grouping?: boolean;
  localize?: boolean;
};

const numberSeparatorsCache = new Map<string, { group: string; decimal: string }>();

function numberSeparators(locale?: string): { group: string; decimal: string } {
  const key = locale ?? '';
  const cached = numberSeparatorsCache.get(key);
  if (cached) return cached;
  let group = ',';
  let decimal = '.';
  try {
    const parts = new Intl.NumberFormat(locale || undefined, { useGrouping: true }).formatToParts(
      12345.6
    );
    group = parts.find((part) => part.type === 'group')?.value ?? ',';
    decimal = parts.find((part) => part.type === 'decimal')?.value ?? '.';
  } catch {
    // Fallback to ASCII separators on invalid locale.
  }
  const result = { group, decimal };
  numberSeparatorsCache.set(key, result);
  return result;
}

function formatDecimalString(
  abs: string,
  locale?: string,
  {
    trimZeros = false,
    grouping = false,
    localize = false
  }: { trimZeros?: boolean; grouping?: boolean; localize?: boolean } = {}
): string {
  const [rawInt, rawFrac] = abs.split('.');
  const { group, decimal } =
    grouping || localize ? numberSeparators(locale) : { group: ',', decimal: '.' };
  const intPart = grouping ? rawInt.replace(/\B(?=(\d{3})+(?!\d))/g, group) : rawInt;
  if (rawFrac === undefined) return intPart;
  if (trimZeros && /^0+$/.test(rawFrac)) return intPart;
  return `${intPart}${localize ? decimal : '.'}${rawFrac}`;
}

export function formatCurrencyValue(
  value: string,
  currency: string,
  locale?: string,
  options?: CurrencyFormatOptions
): string {
  const style = options?.style ?? 'symbol';
  const negative = value.startsWith('-');
  const abs = negative ? value.slice(1) : value;
  const formattedAbs = formatDecimalString(abs, locale, {
    trimZeros: options?.trimZeros ?? false,
    grouping: options?.grouping ?? false,
    localize: options?.localize ?? false
  });
  let body: string;
  if (style === 'code') {
    body = `${currency} ${formattedAbs}`;
  } else {
    const { symbol, position, space } = currencyAffix(currency, locale || undefined);
    const sep = space ? ' ' : '';
    body =
      position === 'suffix' ? `${formattedAbs}${sep}${symbol}` : `${symbol}${sep}${formattedAbs}`;
  }
  if (!negative) return body;
  return style === 'accounting' ? `(${body})` : `-${body}`;
}

let cachedCurrencyOptions: { code: string; label: string }[] | null = null;

export function getCurrencyOptions(): readonly { code: string; label: string }[] {
  if (cachedCurrencyOptions) return cachedCurrencyOptions;
  cachedCurrencyOptions = [...currencyMinorUnits.keys()].sort().map((code) => {
    const symbol = currencyAffix(code).symbol;
    return { code, label: symbol && symbol !== code ? `${code} (${symbol})` : code };
  });
  return cachedCurrencyOptions;
}
