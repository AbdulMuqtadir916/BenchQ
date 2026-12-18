import { normalize } from "./text";

const REQUIREMENT = /^(do you (?:have|hold)|have you (?:earned|completed)|does your resume list) (?:an? )?(associates?|bachelors?|masters?|doctorate|doctoral|phd)(?: degree)? in ([a-z][a-z0-9 ]*)$/;

export const educationWording = (label: string) => REQUIREMENT.exec(normalize(label));
export const NEEDS_CREDENTIAL = "Confirm Yes or No, or add the completed degree and its field of study together in Résumé Builder.";
