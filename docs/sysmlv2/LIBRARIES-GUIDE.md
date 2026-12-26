# Libraries: user guide

A library is a package of your model that you keep and use again in other models. ADIA also comes with the SysML v2 standard libraries.
Everything is on the **Libraries** tab.

## Save a package as a library
1. Choose **Save a package as library…**, or right-click a package in the tree and choose **Save as library…**.
2. Pick the package, give a version (ADIA proposes one) and a short description, then choose **Save**.

If the package refers to something outside it, nothing is saved. The message says what is used and by whom: move it into the package,
or save it as a library of its own first. A version that is already there is not overwritten unless you choose **Replace**.

**New library…** creates an empty library package in the model. Fill it with the normal tools, then save it.

## Use a library in a model
Choose **Use** next to it under **My libraries**. Libraries it needs are added with it. The model now holds a copy of that version, so it
opens on any computer. The library stands under **Libraries** in the tree and cannot be changed there; its elements can be used as types,
in relationships and on views.

- **Update** appears when the folder has a newer version.
- **Remove** takes the library out of the model.
- If the model would lose something, ADIA lists it and waits for your confirmation.
- **Undo** takes back Use, Update and Remove.

## Change a library
Choose **Open for editing**, make the changes, and save it with a new version. Models that use the old version keep it until you update them.

## Share libraries
The shelf is a folder of `.kpar` files. **Change folder…** can point it to a shared drive of your team. **Export** downloads one library as a
file; **Import a file…** adds a `.kpar`, `.sysml` or `.kerml` file to the folder. A `.sysml` or `.kerml` file needs exactly one root package.

## Standard libraries
Search by name or by something inside a library (for example "watt hour"). Pick the package under **Import into** and choose
**Import into model**: ADIA adds `private import <name>::*;` to that package.
