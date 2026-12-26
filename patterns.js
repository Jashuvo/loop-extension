'use strict';

/**
 * Static starter match patterns for the Watch panel's "ready-made expression"
 * picker — for someone who has never written a regex, selector or XPath and
 * wants a working starting point rather than a blank field. Pure data: no
 * function here reads storage or touches the network. Loaded as a plain
 * <script> tag (like i18n.js), not a module, so it stays usable from a bare
 * `chrome.scripting.executeScript` context if that's ever needed later.
 *
 * `pattern` is exactly what gets written into the keywords field — for a
 * `matchType: 'text'` entry with more than one line, that's a newline-joined
 * string, matching normalise()'s own "split on \n" handling of raw text.
 */
const EXPRESSION_LIBRARY = [
  { i18nKey: 'patternId', name: 'Element by ID', matchType: 'selector', pattern: '#your-element-id',
    hint: 'Replace with the target element’s id' },
  { i18nKey: 'patternClass', name: 'Element by class', matchType: 'selector', pattern: '.your-class-name',
    hint: 'Replace with the target class' },
  { i18nKey: 'patternAttr', name: 'Element by attribute', matchType: 'selector', pattern: '[data-status="available"]',
    hint: 'Matches any element with that attribute value' },
  { i18nKey: 'patternMultiple', name: 'Multiple elements at once', matchType: 'selector', pattern: '.price, .stock, .availability',
    hint: 'A comma-separated selector list' },
  { i18nKey: 'patternUrl', name: 'URL pattern', matchType: 'regex', pattern: 'https?://[\\w.-]+\\.[a-zA-Z]{2,}[/\\w.-]*',
    hint: 'Matches http:// and https:// URLs' },
  { i18nKey: 'patternEmail', name: 'Email address', matchType: 'regex', pattern: '[\\w.%+-]+@[\\w.-]+\\.[a-zA-Z]{2,}',
    hint: 'Matches any valid email format' },
  { i18nKey: 'patternCurrency', name: 'Currency amount', matchType: 'regex', pattern: '[$€£¥]\\d+(\\.\\d{2})?',
    hint: 'Matches $99.99, €50, £100.00, etc' },
  { i18nKey: 'patternNumber', name: 'Numeric value', matchType: 'regex', pattern: '\\d+(\\.\\d+)?',
    hint: 'Matches any integer or decimal number' },
  { i18nKey: 'patternPhone', name: 'Phone number', matchType: 'regex', pattern: '\\(?\\d{3}\\)?[-.\\s]?\\d{3}[-.\\s]?\\d{4}',
    hint: 'Matches (555) 123-4567 or 555-123-4567' },
  { i18nKey: 'patternDate', name: 'Date (MM/DD/YYYY)', matchType: 'regex', pattern: '\\d{1,2}/\\d{1,2}/\\d{4}',
    hint: 'Matches 01/15/2024, 12/31/2024, etc' },
  { i18nKey: 'patternText', name: 'Element containing text', matchType: 'xpath', pattern: '//*[contains(text(), \'search text\')]',
    hint: 'Replace ‘search text’ with what to look for' },
  { i18nKey: 'patternNth', name: 'Nth item in a list', matchType: 'xpath', pattern: '(//li)[1]',
    hint: 'Change the index for a different position' },
  { i18nKey: 'patternChild', name: 'Parent-to-child element', matchType: 'xpath', pattern: '//div[@class=\'parent\']/span[@class=\'child\']',
    hint: 'Navigate from a parent element to one of its children' },
  { i18nKey: 'patternStock', name: 'Product availability', matchType: 'text', pattern: 'In Stock\nAvailable\nAdd to Cart\nBuy Now',
    hint: 'One keyword per line; any one appearing counts as a match' },
  { i18nKey: 'patternSale', name: 'Sale or discount', matchType: 'text', pattern: 'Sale\nDiscount\nClearance\n% off',
    hint: 'One keyword per line; any one appearing counts as a match' },
];
