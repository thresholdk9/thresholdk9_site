// Intake form fields, shared by the intake handler (src/intake.js) and the admin client page.

// [field, label, required, maxLength]
export const SECTIONS = [
  ['The Handler', [
    ['handler_name', 'Name', true, 120], ['email', 'Email', true, 200], ['phone', 'Phone', true, 40],
    ['city', 'City', true, 80], ['zip', 'Zip', true, 12],
    ['emergency_name', 'Emergency contact', true, 120], ['emergency_phone', 'Emergency contact phone', true, 40],
    ['program', 'Looking for', true, 80],
  ]],
  ['I. The Raw Identity', [
    ['dog_name', "Dog's name", true, 80], ['dog_breed_age', 'Breed & age', true, 160], ['dog_weight', 'Weight', false, 40],
    ['dog_sex', 'Sex', false, 20], ['dog_fixed', 'Spayed/neutered', false, 10], ['dog_origin', 'Origin', false, 500],
  ]],
  ['II. The Biological Reality', [
    ['medical', 'Medical baseline', false, 2000], ['handling', 'Handling sensitivities', false, 500],
    ['vet', 'Primary vet', true, 200], ['emergency_vet', 'After-hours emergency vet', false, 200], ['rabies', 'Rabies', true, 80],
  ]],
  ['III. The Friction & Triggers', [
    ['bite_history', 'Bite history (broken skin)', true, 10], ['bite_details', 'Bite details', false, 4000],
    ['designation', 'Dangerous/nuisance designation', true, 10], ['designation_details', 'Designation details', false, 1000],
    ['triggers', 'Triggers', false, 500], ['reactions', 'Reactions', false, 300],
  ]],
  ['IV. The Environmental Matrix', [
    ['tools', 'Tools used', false, 500], ['commands', 'Reliable cues', false, 300],
    ['household_adults', 'Adults in home', false, 20], ['household_children', 'Children (ages)', false, 200], ['other_pets', 'Other pets', false, 500],
    ['yard', 'Yard', false, 300], ['fence_height', 'Fence height', false, 40], ['previous_training', 'Previous training', false, 3000],
  ]],
  ['V. The Human Anchor', [
    ['breaking_point', 'Breaking point', true, 3000], ['goals', 'Top three goals', true, 3000], ['vision', 'Six-month vision', false, 3000],
  ]],
  ['VI. The Handler\'s Covenant', [
    ['time_pledge', 'Minutes per day', true, 80], ['lifestyle_pledge', 'Lifestyle pledge', true, 10],
  ]],
  ['Agreement', [
    ['agreement_version', 'Agreement version', true, 20], ['agree', 'Agreed to Client Service Agreement', true, 10],
    ['signature', 'Signature (typed legal name)', true, 160], ['media_optout', 'Declined marketing photos/video', false, 10],
  ]],
];

export const MULTI = new Set(['triggers', 'reactions', 'tools', 'commands', 'yard']);
