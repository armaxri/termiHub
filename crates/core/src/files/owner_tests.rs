use super::{FileOwner, OwnerNames};

#[test]
fn file_owner_serializes_camel_case_with_null_names() {
    let owner = FileOwner {
        uid: Some(1001),
        gid: Some(20),
        user: Some("arne".to_string()),
        group: None,
    };
    let json = serde_json::to_value(&owner).unwrap();
    assert_eq!(
        json,
        serde_json::json!({ "uid": 1001, "gid": 20, "user": "arne", "group": null })
    );
    let back: FileOwner = serde_json::from_value(json).unwrap();
    assert_eq!(back, owner);
}

#[cfg(unix)]
mod unix {
    use super::super::{group_id, group_name, user_id, user_name, OwnerNames};
    use std::os::unix::fs::MetadataExt;

    /// The ids of a file this process just created: its own user and group.
    fn own_ids() -> (u32, u32) {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("mine.txt");
        std::fs::write(&file, "x").unwrap();
        let meta = std::fs::metadata(&file).unwrap();
        (meta.uid(), meta.gid())
    }

    #[test]
    fn root_resolves_both_ways() {
        // uid 0 is `root` on every Unix this builds on.
        assert_eq!(user_name(0).as_deref(), Some("root"));
        assert_eq!(user_id("root"), Some(0));
    }

    #[test]
    fn own_user_and_group_round_trip_through_their_names() {
        let (uid, gid) = own_ids();
        if let Some(name) = user_name(uid) {
            assert_eq!(user_id(&name), Some(uid));
        }
        if let Some(name) = group_name(gid) {
            assert_eq!(group_id(&name), Some(gid));
        }
    }

    #[test]
    fn unknown_names_and_ids_resolve_to_none() {
        assert_eq!(user_id("termihub-no-such-user-8318"), None);
        assert_eq!(group_id("termihub-no-such-group-8318"), None);
        assert_eq!(user_id("bad\0name"), None);
        assert_eq!(user_name(4_000_000_123), None);
    }

    #[test]
    fn of_metadata_reports_the_ids_and_names() {
        let (uid, gid) = own_ids();
        let dir = tempfile::tempdir().unwrap();
        let meta = std::fs::metadata(dir.path()).unwrap();
        let owner = OwnerNames::default().of_metadata(&meta).unwrap();
        assert_eq!(owner.uid, Some(uid));
        assert_eq!(owner.gid, Some(gid));
        assert_eq!(owner.user, user_name(uid));
        assert_eq!(owner.group, group_name(gid));
    }
}

#[test]
fn owner_names_cache_per_id() {
    let mut names = OwnerNames::default();
    let a = names.owner(4_000_000_123, 4_000_000_124);
    let b = names.owner(4_000_000_123, 4_000_000_124);
    assert_eq!(a, b);
    assert_eq!(a.uid, Some(4_000_000_123));
    assert_eq!(a.gid, Some(4_000_000_124));
    assert_eq!(names.users.len(), 1);
    assert_eq!(names.groups.len(), 1);
}

#[cfg(unix)]
#[test]
fn local_listing_and_stat_carry_the_owner() {
    use std::os::unix::fs::MetadataExt;
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("owned.txt");
    std::fs::write(&file, "x").unwrap();
    let meta = std::fs::metadata(&file).unwrap();
    let expected = FileOwner {
        uid: Some(meta.uid()),
        gid: Some(meta.gid()),
        user: super::user_name(meta.uid()),
        group: super::group_name(meta.gid()),
    };

    let listing = crate::files::local::list_dir_sync(dir.path().to_str().unwrap()).unwrap();
    assert_eq!(listing[0].owner.as_ref(), Some(&expected));
    let stat = crate::files::local::stat_sync(file.to_str().unwrap()).unwrap();
    assert_eq!(stat.owner, Some(expected));
}
