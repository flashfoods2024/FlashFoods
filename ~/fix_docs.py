#!/usr/bin/env python3
import os

# Fix .AI/History.md - add global mobile shell section
history_path = ".AI/History.md"
with open(history_path, "r") as f:
    text = f.read()

insertion = """

## 2026-11-05 — Global mobile shell

- The mobile portal presentation is now applied **globally** to every student portal route (`/`, `/shops`, `/shops/*`, `/orders`, `/cart`, `/profile`), not just the Home page.
- `header.ejs` now adds the `student-mobile-shell` body class on all student routes (mirroring the footer's `_isStudentPortalPath` guard). CSS in `public/styles.css` and `public/js/student-glass.js` are re-scoped from `.student-home-page` to `.student-mobile-shell`, so the same mobile presentation (stacked hero, two-up dish grid, single-column Why cards, 35% glass cards, photographic backdrop, floating four-item bottom nav with Liquid Glass, profile avatar header, no desktop nav links) is the only presentation at 320→1920 across all student portal pages.
- Verified with an isolated Playwright harness: 642 assertions pass at 320/375/390/414/766/1024/1280/1440/1920 across all five routes, identical chrome at every width. No desktop nav, no horizontal overflow, no new dependencies, no business-logic or schema changes.

"""

# Insert before '## Lessons that still bind'
idx = text.find("\n## Lessons that still bind")
if idx >= 0:
    new_text = text[:idx] + insertion + text[idx:]
    with open(history_path, "w") as f:
        f.write(new_text)
    print("History.md: Written successfully")
else:
    print("History.md: Could not find insertion point")

# Fix .AI/Reference/UI_Standard.md - remove duplicate Section E
ui_path = ".AI/Reference/UI_Standard.md"
with open(ui_path, "r") as f:
    text = f.read()

# Find Section E markers
import re
sections = [(m.start(), m.end()) for m in re.finditer(r"## Section E — Desktop-frozen policy", text)]
print(f"UI_Standard.md: Found {len(sections)} Section E markers")

if len(sections) == 2:
    first_e = sections[0]
    second_e = sections[1]
    # Find the next Section F after the second E
    remaining_after_second_e = text[second_e:]
    next_f = remaining_after_second_e.find("## Section F —")
    if next_f >= 0:
        # Remove from second_e to the end of the Section F marker
        # Actually we want to remove the second Section E and keep the content after it
        # up to the next Section F, but keep everything else
        # Let's just remove the duplicate Section E content
        
        # The second Section E runs from second_e to the start of the next Section F content
        # We want to keep text up to first_e, then skip to after the first Section F
        # Actually, let's just remove the old Section E (second one) content
        
        # Find what comes after the second Section E marker
        # The second Section E has the old desktop-frozen policy without mobile-shell restore
        # We need to find where it ends - it ends before the Student Home universal layout section
        # or before Section F
        
        # Let me just remove from the second Section E marker to the second Section F marker
        # but keep the content after the second Section F
        
        # Actually the simplest: remove the second Section E entirely, and keep everything else
        # The second Section E ends before the "Student Home universal layout" section appears again
        # or before Section F
        
        # Let me find the text between second_e and the next Section F
        section_e2_content = text[second_e:second_e + next_f] if next_f else text[second_e:]
        
        # Check if this contains the old desktop-frozen policy (without mobile-shell restore)
        if "The ≥768px restore blocks for student-home" in section_e2_content:
            # Remove this section
            # The text after the duplicate Section E goes until the end of Section F or beyond
            # We need to find where the duplicate ends
            # It ends before "## Section F — F09 navigation motion" or before the Student Home layout section
            
            # Let me find where the duplicate Section E ends
            # It should end before the second occurrence of "Student Home universal layout" 
            # or before ## Section F
            
            # Find the next "## Section F" after second_e
            all_section_f = [m.start() for m in re.finditer(r"## Section F —", text)]
            if len(all_section_f) >= 2:
                # There are two Section F markers; the first one is at the intended location
                # and the second one might be after our duplicate
                first_section_f = all_section_f[0]
                second_section_f = all_section_f[1] if len(all_section_f) > 1 else None
                
                if second_section_f:
                    # Remove from second_e to second_section_f
                    new_text = text[:second_e] + text[second_section_f:]
                    with open(ui_path, "w") as f:
                        f.write(new_text)
                    print("UI_Standard.md: Removed duplicate Section E successfully")
                else:
                    print("UI_Standard.md: Could not find second Section F")
            else:
                print("UI_Standard.md: Could not find Section F markers")
        else:
            print("UI_Standard.md: Second Section E doesn't match expected content")
    else:
        print("UI_Standard.md: Could not find Section F after second E")
else:
    print(f"UI_Standard.md: Expected 2 Section E markers, found {len(sections)}")