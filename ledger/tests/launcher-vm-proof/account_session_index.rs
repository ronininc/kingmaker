//! Private profile persistence contract. Only accepts an account ID established by
//! the verified login path; a UI's choice cannot create a credential namespace.
//! Caller must serialize a full operation, including CAS/checks and persistence.
use std::collections::BTreeSet;

#[derive(Default, Clone, Debug, PartialEq, Eq)]
pub struct Index {
    ids: BTreeSet<String>,
    selected: Option<String>,
    // True only after the first verified migration / activation commits.
    // Never fall back to the old slot once true, even after sign-out.
    namespaced: bool,
}

impl Index {
    /// A corrupt persisted index fails closed; it is never replaced with default
    /// (which represents a truly absent index only).
    pub fn from_persisted(
        ids: Vec<String>, selected: Option<String>, namespaced: bool,
    ) -> Result<Self, ()> {
        let count = ids.len();
        if ids.iter().any(|id| credential_key(id).is_none()) { return Err(()); }
        let ids: BTreeSet<_> = ids.into_iter().collect();
        if ids.len() != count
            || (!namespaced && (!ids.is_empty() || selected.is_some()))
            || selected.as_ref().is_some_and(|id| !ids.contains(id)) { return Err(()); }
        Ok(Self { ids, selected, namespaced })
    }

    pub fn ids(&self) -> impl Iterator<Item = &str> { self.ids.iter().map(String::as_str) }
    pub fn selected_id(&self) -> Option<&str> { self.selected.as_deref() }
    pub fn is_namespaced(&self) -> bool { self.namespaced }
}

pub fn credential_key(account_id: &str) -> Option<String> {
    if account_id.is_empty() || account_id.len() > 128 ||
        !account_id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)) { return None; }
    Some(format!("account-session/v2/{account_id}"))
}

/// The generation is a native, random opaque nonce per successful login.
/// It is neither a renderer value nor a credential.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Snapshot {
    pub account_id: String,
    pub generation: String,
}

/// Implement with one durable transaction or crash-recoverable journal,
/// including serialized generation checks. Store must never return a
/// clone of a legacy token on missing v2 lookup or transport failure.
pub trait Store {
    fn index(&self) -> Result<Index, ()>;
    fn generation(&self, key: &str) -> Result<Option<String>, ()>;
    /// Persists and verifies the namespaced record before making the updated
    /// index authoritative; None of the transitions ever deletes the legacy slot.
    /// On error no reader may see a new selected account without valid credentials.
    fn commit(&mut self, index: Index, change: Change<'_>) -> Result<(), ()>;
}

pub enum Change<'a> {
    Set { key: &'a str, payload: &'a [u8], generation: &'a str },
    Remove { key: &'a str, expected_generation: &'a str },
    SelectionOnly,
}

pub fn record_verified_login(
    store: &mut impl Store, account_id: &str, payload: &[u8], generation: &str,
) -> Result<(), ()> {
    let key = credential_key(account_id).ok_or(())?;
    if payload.is_empty() || generation.is_empty() { return Err(()); }
    let mut index = store.index()?;
    // Preserve the current view if it was already explicitly selected.
    if index.selected.is_none() { index.selected = Some(account_id.to_owned()); }
    index.namespaced = true;
    index.ids.insert(account_id.to_owned());
    store.commit(index, Change::Set { key: &key, payload, generation })
}

pub fn migrate_verified_legacy(
    store: &mut impl Store, account_id: &str, payload: &[u8], generation: &str,
) -> Result<(), ()> {
    if store.index()?.namespaced { return Err(()); }
    record_verified_login(store, account_id, payload, generation)
}

pub fn select(store: &mut impl Store, account_id: &str) -> Result<(), ()> {
    let key = credential_key(account_id).ok_or(())?;
    let mut index = store.index()?;
    if !index.ids.contains(account_id) || store.generation(&key)?.is_none() { return Err(()); }
    index.selected = Some(account_id.to_owned());
    store.commit(index, Change::SelectionOnly)
}

pub fn selected(store: &impl Store) -> Result<Option<Snapshot>, ()> {
    let Some(account_id) = store.index()?.selected else { return Ok(None); };
    let key = credential_key(&account_id).ok_or(())?;
    let generation = store.generation(&key)?.ok_or(())?;
    Ok(Some(Snapshot { account_id, generation }))
}

/// Capture selected() BEFORE the network call. A delayed response for A must
/// never clear current view B or a newly signed-in generation of A.
pub fn sign_out_snapshot(store: &mut impl Store, captured: &Snapshot) -> Result<bool, ()> {
    let key = credential_key(&captured.account_id).ok_or(())?;
    let mut index = store.index()?;
    if store.generation(&key)?.as_deref() != Some(&captured.generation) {
        return Ok(false);
    }
    if index.selected.as_deref() == Some(&captured.account_id) { index.selected = None; }
    index.ids.remove(&captured.account_id);
    store.commit(index, Change::Remove { key: &key, expected_generation: &captured.generation })?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct Fake { index: Index, records: BTreeMap<String,(Vec<u8>,String)>, fail: bool }
    impl Store for Fake {
        fn index(&self) -> Result<Index, ()> { Ok(self.index.clone()) }
        fn generation(&self, key: &str) -> Result<Option<String>, ()> {
            Ok(self.records.get(key).map(|v| v.1.clone()))
        }
        fn commit(&mut self, index: Index, change: Change<'_>) -> Result<(), ()> {
            if self.fail { return Err(()); }
            match change {
                Change::Set { key, payload, generation } => {
                    self.records.insert(key.to_string(), (payload.to_vec(), generation.to_owned()));
                },
                Change::Remove { key, expected_generation } => {
                    if self.generation(key)?.as_deref() != Some(expected_generation) { return Err(()); }
                    self.records.remove(key);
                },
                Change::SelectionOnly => {},
            }
            self.index = index;
            Ok(())
        }
    }
    #[test]
    fn multiple_stay_live_and_select_never_switches_other_accounts_off() {
        let mut s = Fake::default();
        for id in ["alpha","beta","gamma","delta"] { record_verified_login(&mut s,id,id.as_bytes(),id).unwrap(); }
        assert_eq!(selected(&s).unwrap().unwrap().account_id,"alpha");
        select(&mut s,"gamma").unwrap();
        assert_eq!(selected(&s).unwrap().unwrap().account_id,"gamma");
        assert_eq!(s.records.len(),4);
        assert!(select(&mut s,"unverified").is_err());
        assert!(credential_key("../unverified").is_none());
    }
    #[test]
    fn late_sign_out_does_not_sign_out_new_view_or_new_generation() {
        let mut s = Fake::default();
        record_verified_login(&mut s,"alpha",b"synthetic-a","g1").unwrap();
        record_verified_login(&mut s,"beta",b"synthetic-b","g1").unwrap();
        let captured = selected(&s).unwrap().unwrap();
        select(&mut s,"beta").unwrap();
        record_verified_login(&mut s,"alpha",b"synthetic-a2","g2").unwrap();
        assert!(!sign_out_snapshot(&mut s,&captured).unwrap());
        select(&mut s,"alpha").unwrap();
        let current = selected(&s).unwrap().unwrap();
        select(&mut s,"beta").unwrap();
        assert!(sign_out_snapshot(&mut s,&current).unwrap());
        assert_eq!(selected(&s).unwrap().unwrap().account_id,"beta");
        assert_eq!(s.records.len(),1);
    }
    #[test]
    fn corrupt_persisted_index_is_never_interpreted_as_legacy() {
        assert!(Index::from_persisted(vec!["alpha".into(),"alpha".into()],None,true).is_err());
        assert!(Index::from_persisted(vec!["alpha".into()],Some("beta".into()),true).is_err());
        assert!(Index::from_persisted(vec!["alpha".into()],None,false).is_err());
        assert!(Index::from_persisted(vec![],None,true).unwrap().is_namespaced());
    }

    #[test]
    fn failed_migration_never_commits_and_verified_migration_cannot_repeat_after_sign_out() {
        let mut s = Fake { fail: true, ..Default::default() };
        assert!(migrate_verified_legacy(&mut s,"legacy",b"synthetic","g1").is_err());
        assert_eq!(selected(&s).unwrap(),None);
        assert!(!s.index.namespaced);
        s.fail = false;
        migrate_verified_legacy(&mut s,"legacy",b"synthetic","g1").unwrap();
        let current = selected(&s).unwrap().unwrap();
        sign_out_snapshot(&mut s,&current).unwrap();
        assert!(migrate_verified_legacy(&mut s,"legacy",b"synthetic","g1").is_err());
        assert_eq!(selected(&s).unwrap(),None);
    }
}
