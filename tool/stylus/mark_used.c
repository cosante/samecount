// The export Stylus looks for in a module that grows its heap (the Rust SDK has the same one).
__attribute__((import_module("vm_hooks"), import_name("pay_for_memory_grow"))) extern void pay_for_memory_grow(unsigned int pages);
__attribute__((export_name("mark_used"))) void mark_used(void) {
    pay_for_memory_grow(0);
    __builtin_trap();
}
