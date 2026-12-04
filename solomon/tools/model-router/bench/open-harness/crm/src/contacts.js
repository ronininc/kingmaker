// Contact records. A contact is { id, name, email, company, createdAt }.

let nextId = 1;

export function createContact({ name, email, company = null }, now = new Date()) {
  if (!name || !String(name).trim()) throw new Error("a contact needs a name");
  return {
    id: `c_${nextId++}`,
    name: String(name).trim(),
    email: email ?? null,
    company,
    createdAt: now.toISOString(),
  };
}

export function findByEmail(contacts, email) {
  return contacts.find((contact) => contact.email === email) || null;
}

export function contactsAtCompany(contacts, company) {
  return contacts.filter((contact) => contact.company === company);
}
