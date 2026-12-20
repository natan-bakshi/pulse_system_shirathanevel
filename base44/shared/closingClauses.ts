// Legacy signed agreements have no flag; preserve their previously signed scope.
export function exceptionalChargesEnabled(snapshot){
 return snapshot?.exceptional_enabled!==false&&snapshot?.require_token!==false;
}
// A card may be required for regular milestones without exceptional authorization.
export function closingClauses(clauses,requireToken,requireDeposit,exceptionalEnabled=true){
 return (clauses||[]).filter(c=>(c.code!=="exceptional"||exceptionalEnabled)&&
  (requireToken||(!["token","regular","exceptional"].includes(c.code)&&(c.code!=="fee"||requireDeposit))));
}
// Explicit references in custom legal text must be reviewed, not silently rewritten.
// Also used to fall back to neutral operational templates if a custom message conflicts.
export const mentionsExceptionalCharges=value=>/(?:200\s*[%％]|(?:מקר(?:ה|י)\s*קצה|חיוב(?:י(?:ם)?)?\s*חריג(?:י(?:ם)?)?|גביי?ה\s*חריגה|תשלום(?:ים)?\s*חריג(?:ים)?|פי\s*(?:שניים|שתיים|2)\s*(?:ממחיר|מהמחיר|מהסכום))|(?:exceptional\s+(?:charges?|amounts?|payments?)|(?:edge|extreme)\s+cases?|(?:twice|double)\s+(?:the\s+)?(?:event|contract|agreed)\s+(?:price|amount)))/iu.test(String(value??""));
export function withoutCardClauses(snapshot){
 const select=clauses=>closingClauses(clauses,false,snapshot.require_deposit);
 return {...snapshot,clauses:select(snapshot.clauses),translations:snapshot.translations?Object.fromEntries(Object.entries(snapshot.translations).map(([lang,v]:[string,any])=>[lang,{...v,clauses:select(v.clauses)}])):undefined};
}