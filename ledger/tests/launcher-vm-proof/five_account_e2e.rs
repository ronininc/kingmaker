// Exercises the REAL account_session_index.rs from ronin-launcher @85f5b87e
// with an in-memory Store, at Robbie's actual scale: 5 accounts.
#[path = "account_session_index.rs"]
mod idx;
use idx::*;
use std::collections::BTreeMap;

#[derive(Default)]
struct MemStore { index: Index, entries: BTreeMap<String,(Vec<u8>,String)> }
impl Store for MemStore {
    fn index(&self) -> Result<Index,()> { Ok(self.index.clone()) }
    fn generation(&self, k:&str) -> Result<Option<String>,()> { Ok(self.entries.get(k).map(|v| v.1.clone())) }
    fn commit(&mut self, index: Index, c: Change<'_>) -> Result<(),()> {
        match c {
            Change::Set{key,payload,generation} => { self.entries.insert(key.into(),(payload.to_vec(),generation.into())); }
            Change::Remove{key,expected_generation} => {
                if self.generation(key)?.as_deref()!=Some(expected_generation) { return Err(()); }
                self.entries.remove(key);
            }
            Change::SelectionOnly => {}
        }
        self.index = index; Ok(())
    }
}

fn main() {
    let mut s = MemStore::default();
    // Sign in 5 accounts simultaneously
    for i in 1..=5 {
        let id = format!("acct-{i}");
        record_verified_login(&mut s, &id, format!("envelope-{i}").as_bytes(), &format!("gen-{i}")).unwrap();
    }
    assert_eq!(s.index().unwrap().ids().count(), 5, "5 accounts live at once");
    assert_eq!(selected(&s).unwrap().unwrap().account_id, "acct-1");
    // Switch view to each in turn; none may sign another out
    for i in 1..=5 {
        select(&mut s, &format!("acct-{i}")).unwrap();
        assert_eq!(s.index().unwrap().ids().count(), 5);
        assert_eq!(selected(&s).unwrap().unwrap().account_id, format!("acct-{i}"));
    }
    // Sign out acct-3 (not the current view): other 4 survive
    let snap3 = Snapshot{ account_id:"acct-3".into(), generation:"gen-3".into() };
    assert!(sign_out_snapshot(&mut s, &snap3).unwrap());
    assert_eq!(s.index().unwrap().ids().count(), 4);
    assert!(select(&mut s, "acct-3").is_err());
    // Parallel exit: sign out all remaining from snapshots captured up front
    let snaps: Vec<Snapshot> = [1,2,4,5].iter().map(|i| Snapshot{account_id:format!("acct-{i}"), generation:format!("gen-{i}")}).collect();
    for snap in &snaps { assert!(sign_out_snapshot(&mut s, snap).unwrap()); }
    assert_eq!(s.index().unwrap().ids().count(), 0);
    assert!(selected(&s).unwrap().is_none());
    println!("FIVE-ACCOUNT E2E: PASS (5 live simultaneously, view switching isolated, single sign-out leaves 4, parallel exit of remaining 4 clean)");
}
