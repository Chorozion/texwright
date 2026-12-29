/**
 * XML text for Office files: escaping, and a small element builder.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/**
 * Text that is safe in an XML 1.0 file. Control characters, lone surrogates and
 * U+FFFE/U+FFFF are not allowed there even escaped (Word calls the file corrupt), so they go.
 */
export function xmlText(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function xmlAttr(s: string): string {
  return xmlText(s).replace(/"/g, "&quot;").replace(/\t/g, "&#9;").replace(/\n/g, "&#10;").replace(/\r/g, "&#13;");
}

export type AttrValue = string | number | boolean | undefined | null;

/** `<name a="1">children</name>`; attributes that are undefined or null are left out, and children are already XML. */
export function el(name: string, attrs?: Record<string, AttrValue> | null, ...children: (string | undefined | false)[]): string {
  let out = `<${name}`;
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) out += ` ${k}="${xmlAttr(v === true ? "1" : v === false ? "0" : String(v))}"`;
  const body = children.filter(Boolean).join("");
  return body ? `${out}>${body}</${name}>` : `${out}/>`;
}
