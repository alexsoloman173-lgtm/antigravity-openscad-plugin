# OpenSCAD Customizer Syntax

Declare customizable parameters at the **very top** of the `.scad` file before any `module`, `function`, or geometry statement (`{`). Both OpenSCAD's native Customizer and Antigravity's **OpenSCAD 3D** live preview parse these annotations.

## Tab Groups

```openscad
/* [Dimensions] */
width = 80;       // [20:1:200]

/* [Options] */
add_lip = true;

/* [Hidden] */
$fn = 96;
epsilon = 0.01;
```

Anything under `/* [Hidden] */` or starting with `$` is hidden from the Customizer UI.

## Parameter Control Types

- **Numeric slider (`[min:max]` or `[min:step:max]`)**:
  ```openscad
  // Wall thickness in mm
  wall = 2.4; // [1.2:0.4:6.0]
  slots = 4;  // [1:12]
  ```
- **Dropdown (`[opt1, opt2]` or `[val:Label, ...]`)**:
  ```openscad
  pattern = "hex"; // [hex, grid, solid]
  bolt_size = 3;   // [3:M3, 4:M4, 5:M5]
  ```
- **Checkbox**:
  ```openscad
  enable_cutout = false;
  ```
- **Plain numeric / string / vector**:
  ```openscad
  label_text = "A1";
  offset_xy = [0, 0];
  ```

## Rules for Compatibility

1. Assign simple **literal values** only (`10`, `2.5`, `"hex"`, `true`, `[1, 2]`). Do not compute Customizer variables from expressions or other variables (put derived variables below or inside `/* [Hidden] */`).
2. Put a brief `// Description` comment immediately above each parameter so users understand units (`mm`, `deg`).
3. Underscores in variable names (`wall_thickness`) render as spaces in the UI (`wall thickness`).
