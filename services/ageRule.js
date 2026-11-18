// 19-rated works by age, shared by the chatbot, the home rows and the explore tab.
// Age: 만 나이 on today's Seoul date. No/invalid birth date counts as under 19.
// The birth date is never logged or returned by the callers.
const seoulToday = (now) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(now));

function fullAge(birthDate, today) {
  if (typeof birthDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate) || birthDate > today) return null;
  const age = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return today.slice(5) < birthDate.slice(5) ? age - 1 : age;
}

// EXCLUDE_19: under 19 or unknown age. DEMOTE_19: adults (19 after the rest). NONE: an adult who
// asked for adult works (chatbot only).
const ageRuleFor = (age, adultRequested = false) => (age === null || age < 19 ? 'EXCLUDE_19' : adultRequested ? 'NONE' : 'DEMOTE_19');

module.exports = { seoulToday, fullAge, ageRuleFor };
