/** True when the link opens an app through one of these schemes (never a web page). */
export const isAppLink = (url: string, schemes: string[]): boolean => {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase();
  return !!scheme && schemes.includes(scheme) && URL.canParse(url);
};
